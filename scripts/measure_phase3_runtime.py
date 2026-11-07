"""Repeatable structural workload measurement; NO real ASR/speaker inference.

Run: uv run --locked --no-sync scripts/measure_phase3_runtime.py
Optional MIA_VAD_ASR_SOURCE_ROOT also measures the actual app/coordinator/VAD path
with the existing deterministic external streaming fixture and fake offline ASR.
"""

import asyncio
import importlib.util
import json
import os
import sys
import time
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace as Record

import numpy as np

from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.application._asr_normalization import (
    Coordinates,
    CropBounds,
    normalize_asr_result,
)
from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    Identity,
    Observation,
    ObservationError,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


def observation(index, final=True):
    normalized = normalize_asr_result(
        Record(text="Measured original transcript text", words=None, segment_id=index,
               backend_name="structural-workload"), coordinates=Coordinates.SESSION_ABSOLUTE,
        crop=CropBounds(index, index+1),
    )
    return Observation(Identity("workload", 0, str(index), index, 0, index), normalized,
                       index*1000+100, index*1000+900, index*1000, (index+1)*1000, (), final)


def distribution(values):
    return {"p50_ms": float(np.percentile(values, 50)),
            "p95_ms": float(np.percentile(values, 95)), "max_ms": max(values)}


def closed_workload(limit, count=600, trace=True):
    router = ResultTranscriptRouter(ReconciliationFSM("workload"), history_limit=limit)
    times = []
    if trace:
        tracemalloc.start()
    for i in range(count):
        item = observation(i)
        start = time.perf_counter()
        router.accept(item)
        router.deliver(lambda payload: None)
        times.append((time.perf_counter()-start)*1000)
    current, peak = tracemalloc.get_traced_memory() if trace else (None, None)
    if trace:
        tracemalloc.stop()
    state = router.fsm._reliable_state
    return {"count": count, "limit": limit, **distribution(times[-100:]),
            "retained_history": len(state.history), "retained_contents": len(state.contents),
            "outbox": len(router.pending_output), "traced_current_bytes": current,
            "traced_peak_bytes": peak,
            "timing_scope": f"last 100 candidate/serialization/delivery calls; tracemalloc={trace}"}


def active_capacity():
    router = ResultTranscriptRouter(ReconciliationFSM("workload"))
    for i in range(257):
        try:
            router.accept(observation(i, final=False))
            router.deliver(lambda payload: None)
        except ObservationError as exc:
            return {"accepted": i, "blocked_index": i, "error": str(exc)}
    return {"error": "expected configured gate did not occur"}


def duplicate_contention():
    router = ResultTranscriptRouter(ReconciliationFSM("workload"))
    item = observation(0)
    router.accept(item)
    def retry(_):
        start = time.perf_counter()
        assert router.accept(item) == ()
        return (time.perf_counter()-start)*1000
    with ThreadPoolExecutor(max_workers=4) as pool:
        values = list(pool.map(retry, range(256)))
    return {"workers": 4, "retries": 256, **distribution(values),
            "scope": "lock plus identical-retry fast path; not inference concurrency"}


async def speaker_behavior():
    class Extractor:
        def extract(self, audio_slice):
            return SpeakerEmbedding(np.array([1., 0., 0.], dtype=np.float32),
                                    speech_duration_ms=audio_slice.duration_ms, confidence=.9)

    diarizer = PyannoteDiarizer(extractor=Extractor())
    router = ResultTranscriptRouter(ReconciliationFSM("workload"))
    bridge = CompletedSegmentBridge(router, diarizer)
    named = confirmed = 0
    for i in range(32):
        segment = Record(segment_id=i, crop_start_time_s=float(i), crop_end_time_s=float(i+1),
                         speech_start_time_s=i+.1, speech_end_time_s=i+.9, sample_rate=16000,
                         waveform=np.ones(16000, dtype=np.float32)*.1)
        projected = Record(segment_id=i, text="Speaker policy workload", words=None,
                           backend_name="fixture", crop_start_time_s=float(i),
                           crop_end_time_s=float(i+1))
        output = await bridge.accept_completed(segment, projected,
                                               Identity("workload", 0, str(i), i, 0, i))
        unit = router.fsm._reliable_state.contents[(0, i)]
        named += sum(speakers[0] is not None for speakers, _, _ in unit.evidence.values())
        confirmed += sum(p.speaker_id is not None for p in output)
        router.deliver(lambda payload: None)
    return {"content_units": 32, "raw_homogeneous_named_units": named,
            "public_confirmed_units": confirmed, "public_unknown_units": 32-confirmed,
            "threshold": router.fsm._stability_threshold,
            "registry_observations": sum(c.observation_count for c in diarizer.registry.get_clusters()),
            "scope": "actual PyannoteDiarizer turn/registry logic; synthetic fixed embeddings; NO speaker model"}


async def app_latency():
    root = os.environ.get("MIA_VAD_ASR_SOURCE_ROOT")
    if not root:
        return {"status": "NOT VERIFIED: external source root not provided"}
    sys.path.insert(0, root)
    def module(name, path):
        spec = importlib.util.spec_from_file_location(name, path)
        loaded = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(loaded)
        return loaded
    external = module("phase3_bench_external", Path(root)/"tests/test_dual_track_vad_asr_integration.py")
    harness = module("phase3_bench_app", Path(__file__).resolve().parents[1]/
                     "tests/integration/test_phase3_application_audio.py")
    values = []
    for _ in range(10):
        _, _, binding, client, _ = harness.attach(external)
        audio = harness.waveform(16000)
        start = time.perf_counter()
        await binding.feed(audio)
        await binding.flush()
        values.append((time.perf_counter()-start)*1000)
        assert client.messages[-1]["segment"]["is_final"]
        await binding.close()
    return {"runs": 10, "audio_seconds_per_run": 3, **distribution(values),
            "scope": "app + actual coordinator/VAD/projector + fake ASR/turns + in-memory client; no network/model latency"}


if __name__ == "__main__":
    result = {"targets": {"candidate_p95_ms": 50, "history_records": 256,
                          "note": "DESIGN TARGETS for structural workload, not production SLA"},
              "closed_32": closed_workload(32), "closed_256": closed_workload(256),
              "closed_256_uninstrumented": closed_workload(256, trace=False),
              "active_capacity": active_capacity(), "duplicate_contention": duplicate_contention(),
              "speaker_behavior": asyncio.run(speaker_behavior()),
              "app_latency": asyncio.run(app_latency())}
    print(json.dumps(result, indent=2))
