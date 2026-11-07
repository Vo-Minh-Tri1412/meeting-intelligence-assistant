"""Real existing coordinator -> opt-in app -> v0.1 transcript, with passive tracing."""

import argparse
import asyncio
import dataclasses
import hashlib
import json
import os
import sys
import time
import traceback
from pathlib import Path

import numpy as np

from scripts.e1_benchmark.prepare import write_json
from scripts.e1_benchmark.run import Memory, sha


def pcm_sha(audio):
    return hashlib.sha256(np.asarray(audio, dtype="<f4").tobytes()).hexdigest()


def validate_public(payloads, duration_s):
    """Check serialized lifecycle/identity only; do not certify acoustic content."""
    seen, latest, errors = set(), {}, []
    for row in payloads:
        identity = row["segment_id"], row["revision"]
        if identity in seen:
            errors.append("duplicate segment/revision")
        seen.add(identity)
        if (row["start_ms"] < 0 or row["start_ms"] > round(duration_s*1000)+1 or
                (row["end_ms"] is not None and not row["start_ms"] <= row["end_ms"] <= round(duration_s*1000)+1)):
            errors.append("invalid public interval")
        prior = latest.get(row["segment_id"])
        if prior and (prior["is_final"] or row["revision"] <= prior["revision"] or row["sequence"] != prior["sequence"]):
            errors.append("illegal revision/finalization")
        latest[row["segment_id"]] = row
    if any(not row["is_final"] for row in latest.values()):
        errors.append("unfinalized output at EOF")
    return {"errors": errors, "latest": list(latest.values()), "payloads": len(payloads),
            "scope": "Schema/lifecycle only; word completeness, speaker accuracy and remote client ACK unverified"}


def imports(external):
    root = Path.cwd()
    # Primary interpreter is the existing MIA environment. Reuse only already
    # installed model/runtime packages as a last-resort process-local search path.
    runtime = Path(external)/"ASR_Benchmark/.venv/Lib/site-packages"
    sys.path.append(str(runtime))
    for path in [Path(external), root/"apps/api/src", *root.glob("packages/*/src")]:
        sys.path.insert(0, str(path))


def make_tracers(cfg):
    from ASR.backends.sherpa_offline import SherpaOfflineConfig, SherpaZipformerOfflineBackend
    from ASR.backends.sherpa_streaming import SherpaZipformerStreamingBackend
    from ASR.streaming_contracts import StreamingASRConfig
    from VAD.pipeline.ingest import VADIngestAdapter

    class Streaming(SherpaZipformerStreamingBackend):
        def create_session(self, *args, **kwargs):
            session = super().create_session(*args, **kwargs)
            accept, finalize = session.accept_audio_chunk, session.finalize

            def traced_accept(audio, **options):
                t0 = time.perf_counter()
                result = accept(audio, **options)
                self.trace.append({"op": "accept", "session": session.session_id,
                    "samples": len(audio), "first_sample_index": options.get("first_sample_index"),
                    "input_sha256": pcm_sha(audio), "text": result.text,
                    "seconds": time.perf_counter()-t0})
                return result

            def traced_finalize():
                before = session.state.value
                t0 = time.perf_counter()
                result = finalize()
                self.trace.append({"op": "finalize", "session": session.session_id, "state_before": before,
                    "text": result.text, "source_samples": session.total_source_samples,
                    "seconds": time.perf_counter()-t0})
                return result

            session.accept_audio_chunk, session.finalize = traced_accept, traced_finalize
            return session

    class Offline(SherpaZipformerOfflineBackend):
        def transcribe(self, request):
            segment = request.segment_audio
            t0 = time.perf_counter()
            result = super().transcribe(request)
            self.trace.append({"segment_id": segment.segment_id,
                "crop_start_sample": segment.crop_start_sample, "crop_end_sample": segment.crop_end_sample,
                "crop_start_s": segment.crop_start_time_s, "crop_end_s": segment.crop_end_time_s,
                "input_sha256": pcm_sha(segment.waveform), "samples": len(segment.waveform),
                "text": result.text, "words": None if result.words is None else [dataclasses.asdict(w) for w in result.words],
                "seconds": time.perf_counter()-t0})
            return result

    class VAD(VADIngestAdapter):
        def feed(self, audio, first_sample_index):
            spans = super().feed(audio, first_sample_index)
            self.trace.append({"op": "feed", "first_sample_index": first_sample_index,
                               "samples": len(audio), "spans": [dataclasses.asdict(s) for s in spans]})
            return spans

        def flush(self):
            spans = super().flush()
            self.trace.append({"op": "flush", "spans": [dataclasses.asdict(s) for s in spans]})
            return spans

    models = Path(cfg["external_root"])/"ASR_Benchmark/Models"
    s01 = Streaming(StreamingASRConfig(models_root=models, profile="chunk32", num_threads=2))
    s02 = Offline(SherpaOfflineConfig(models_root=models, num_threads=2))
    return s01, s02, VAD


async def execute(case, s01, s02, VAD):
    from ASR.coordinator import DualTrackASRCoordinator
    from VAD.pipeline.streaming_handoff import StreamingAudioHandoffBuffer

    from meeting_api.main import create_app
    from meeting_api.settings import Settings
    from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
    from meeting_contracts.models.transcript import TranscriptSegment

    assert sha(case["input_path"]) == case["input_file_sha256"]
    audio = np.load(case["input_path"], allow_pickle=False)
    assert pcm_sha(audio) == case["input_pcm_sha256"]
    s01.trace, s02.trace = [], []
    vad = VAD(sample_rate=16000)
    vad.trace = []
    handoff = StreamingAudioHandoffBuffer(sample_rate=16000, adapter=vad)

    class Diarizer(PyannoteDiarizer):
        async def diarize_turns(self, audio_slice):
            turns = await super().diarize_turns(audio_slice)
            self.trace.append({"start_ms": audio_slice.start_ms, "end_ms": audio_slice.end_ms,
                "input_sha256": pcm_sha(audio_slice.samples), "turns": [dataclasses.asdict(t) for t in turns],
                "registry_speaker_ids": self.registry.speaker_ids})
            return turns

    diarizer = Diarizer()
    diarizer.trace = []

    class Client:
        def __init__(self):
            self.messages = []

        async def send_json(self, message):
            TranscriptSegment.model_validate(message["segment"])
            self.messages.append(message)

    # Same opt-in binding as Phase 3/4; setting applies only to this test app instance.
    app = create_app(Settings(_env_file=None, completed_audio_enabled=True))
    client = Client()
    name = case["case_id"]
    app.state.rooms.rooms[name].append(client)
    producer = DualTrackASRCoordinator(s01, s02, session_id=name, sample_rate=16000, handoff_buffer=handoff)
    binding = app.state.attach_completed_audio(name, producer, diarizer)
    t0 = time.perf_counter()
    error = None
    preflush_payloads = 0
    try:
        for start in range(0, len(audio), 5120):
            await binding.feed(audio[start:start+5120], first_sample_index=start)
        preflush_payloads = len(client.messages)
        await binding.flush()
        await binding.close()
    except Exception:
        error = traceback.format_exc()
    elapsed = time.perf_counter()-t0
    intervals, crops = [], []
    for row in producer.get_all_utterances():
        segment = row.segment_audio
        if segment is not None:
            intervals.append([segment.speech_start_time_s, segment.speech_end_time_s])
            start, end = segment.crop_start_sample, segment.crop_end_sample
            crops.append({"segment_id": segment.segment_id, "start_sample": start, "end_sample": end,
                "speech_start_s": segment.speech_start_time_s, "speech_end_s": segment.speech_end_time_s,
                "waveform_matches_submitted_source": pcm_sha(segment.waveform) == pcm_sha(audio[start:end]),
                "projected_text": row.offline_projected_result.text if row.offline_projected_result else None})
    public = [m["segment"] for m in client.messages]
    result = {"case": case, "status": "ERROR" if error else "COMPLETED", "error": error,
        "duration_s": len(audio)/16000, "elapsed_s": elapsed, "rtf": elapsed/(len(audio)/16000),
        "vad_trace": vad.trace, "accepted_speech_intervals_s": intervals,
        "rejected_intervals_definition": "Complement of accepted_speech_intervals_s within [0,duration); not independently labeled silence",
        "crops": crops, "s01_trace": s01.trace, "s02_trace": s02.trace,
        "s01_accept_calls": sum(r["op"] == "accept" for r in s01.trace), "s02_invocations": len(s02.trace),
        "diarization": diarizer.trace, "diarizer_calls": len(diarizer.trace),
        "diarizer_identity": {"adapter": "PyannoteDiarizer", "extractor": type(diarizer.extractor).__name__,
            "actual_backend": type(diarizer.extractor._fallback).__name__, "neural_embed_fn": diarizer.extractor._embed_fn is not None,
            "neural_model_loaded": diarizer.extractor._inference_model is not None,
            "device": "CPU NumPy", "energy_threshold": diarizer.energy_threshold},
        "producer_events": [{"type": e.event_type.value, "utterance_id": e.utterance_id, "revision": e.revision,
            "text": e.text, "is_final": e.is_final, "error": e.error} for e in producer.get_events()],
        "public_payloads": public, "payloads_before_flush": preflush_payloads,
        "integrity": validate_public(public, len(audio)/16000), "pending_audio_bytes": binding.pending_audio_bytes,
        "pending_postroll_spans": handoff.pending_span_count, "handoff_flushed": handoff.is_flushed,
        "experimental_speakers": False, "producer_lifecycle": False,
        "execution_level": "Engine and actual opt-in application serialization/delivery to in-process recipient; no network audio ingress, browser rendering or remote ACK"}
    if error:
        producer.close()  # Explicitly failed run: no fabricated repair or replay.
    return result


def run(output, stage, limit=None):
    out = Path(output).resolve()
    cfg = json.loads((out/"baseline.json").read_text(encoding="utf-8"))
    gates = json.loads((out/"data_gates.json").read_text(encoding="utf-8"))
    if stage not in ("E2", "E4") or not gates[stage]["authorize_inference"]:
        raise ValueError("Stage/data gate does not authorize inference")
    cases = [json.loads(line) for line in (out/"cases.jsonl").open(encoding="utf-8")]
    cases = [r for r in cases if r["stage"] == stage]
    assert len(cases) <= (25 if stage == "E2" else 1)
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      OMP_NUM_THREADS="2", MKL_NUM_THREADS="2")
    imports(cfg["external_root"])
    import importlib.metadata
    import platform
    write_json(out/"environment.json", {"executable": sys.executable, "python": platform.python_version(),
        "runtime_search_path": str(Path(cfg["external_root"])/"ASR_Benchmark/.venv/Lib/site-packages"),
        "resolution": "Existing MIA packages first; existing external native packages appended in this process only",
        "versions": {p: importlib.metadata.version(p) for p in ("numpy", "scipy", "soundfile", "sherpa-onnx", "pydantic", "pydantic-settings", "fastapi", "psutil")}})
    (out/"traces").mkdir(exist_ok=True)
    remaining = [c for c in cases if not (out/"traces"/(c["case_id"]+".json")).exists()]
    if limit is not None:
        remaining = remaining[:limit]
    if not remaining:
        print("No new cases; retained traces are not rerun")
        return
    memory = Memory()
    loaded = time.perf_counter()
    s01, s02, vad = make_tracers(cfg)
    load_s = time.perf_counter()-loaded
    try:
        for case in remaining:
            result = asyncio.run(execute(case, s01, s02, vad))
            result["resources"] = memory.values()
            result["model_load_s"] = load_s
            write_json(out/"traces"/(case["case_id"]+".json"), result)
            print(json.dumps({"case": case["case_id"], "status": result["status"],
                "s01_accept": result["s01_accept_calls"], "s02_invocations": result["s02_invocations"],
                "public": len(result["public_payloads"]), "integrity": result["integrity"]["errors"]}), flush=True)
    finally:
        s01.close()
        s02.close()
        memory.stop.set()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--stage", choices=["E2", "E4"], required=True)
    parser.add_argument("--limit", type=int)
    args = parser.parse_args()
    run(args.output, args.stage, args.limit)
