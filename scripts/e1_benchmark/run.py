"""Real external ASR adapters, CPU-bounded and checkpointed per prediction."""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import threading
import time
import traceback
from pathlib import Path

import numpy as np

from .metrics import normalize


def sha(path):
    with Path(path).open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def load_backend(model, config):
    sys.path.insert(0, config["external_root"])
    if model == "S01":
        from ASR.backends.sherpa_streaming import SherpaZipformerStreamingBackend
        from ASR.streaming_contracts import StreamingASRConfig
        backend = SherpaZipformerStreamingBackend(StreamingASRConfig(
            models_root=config["models_root"], num_threads=config["threads"], profile="chunk32"))
        return backend, "native_stateful_streaming_chunk32_unpaced"
    if model == "S02":
        from ASR.backends.sherpa_offline import SherpaOfflineConfig, SherpaZipformerOfflineBackend
        return SherpaZipformerOfflineBackend(SherpaOfflineConfig(
            models_root=config["models_root"], num_threads=config["threads"])), "offline_full_clip"
    from ASR.backends.pho_whisper import PhoWhisperConfig, PhoWhisperOfflineBackend
    backend = PhoWhisperOfflineBackend(PhoWhisperConfig(
        model_dir=config["pho_model_dir"], num_threads=config["threads"], local_files_only=True))
    backend.ensure_loaded()
    return backend, "offline_full_clip_small_int8_beam1_no_vad_no_prev_context"


def recognize(backend, model, audio, index):
    if model == "S01":
        session = backend.create_session(session_id=f"e1-{index}", sample_rate=16000)
        try:
            for offset in range(0, len(audio), 10240):
                session.accept_audio_chunk(audio[offset:offset+10240], sample_rate=16000,
                                           first_sample_index=offset)
            return session.finalize().text
        finally:
            session.close()
    from ASR.contracts import ASRRequest
    from VAD.pipeline.asr_contracts import SpeechSegmentAudio
    from VAD.pipeline.contracts import VADSegment
    duration = len(audio)/16000
    segment = SpeechSegmentAudio(index, VADSegment(0., duration), 0, len(audio), 0., duration,
                                 16000, audio, is_last=True)
    return backend.transcribe(ASRRequest(segment, language="vi")).text


def model_assets(model, cfg):
    root = Path(cfg["models_root"])
    if model == "S01":
        folder = root/"S01_Zipformer_30M/streaming"
        files = sorted(folder.glob("*-chunk-32-left-128.fp16.onnx"))+[folder/"config.json", folder/"bpe.model"]
    elif model == "S02":
        folder = root/"S02_Zipformer_150M"
        files = sorted(folder.glob("*.int8.onnx"))+[folder/"config.json", folder/"bpe.model"]
    else:
        files = sorted(Path(cfg["pho_model_dir"]).iterdir())
    return [{"path": str(p), "bytes": p.stat().st_size, "sha256": sha(p)} for p in files if p.is_file()]


class Memory:
    def __init__(self):
        import psutil
        self.process = psutil.Process()
        self.peak = 0
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.poll, daemon=True)
        self.thread.start()

    def poll(self):
        while not self.stop.wait(.02):
            self.peak = max(self.peak, self.process.memory_info().rss)

    def values(self):
        info = self.process.memory_info()
        return {"rss_bytes": info.rss, "sampled_process_peak_rss_bytes": max(self.peak, info.rss),
                "windows_lifetime_peak_wset_bytes": getattr(info, "peak_wset", None),
                "vram_bytes": None, "gpu_status": "NOT_USED_CPU; NO_CUDA_DEVICE_OBSERVED"}


def run(config_path, model, smoke=False, limit=None):
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    out = Path(cfg["output"])
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      OMP_NUM_THREADS=str(cfg["threads"]), MKL_NUM_THREADS=str(cfg["threads"]))
    memory = Memory()
    started = time.perf_counter()
    name = ("smoke_" if smoke else "")+model
    try:
        assets = model_assets(model, cfg)
        backend, mode = load_backend(model, cfg)
        load_s = time.perf_counter()-started
    except Exception:
        failure = {"model": model, "status": "BLOCKED", "error": traceback.format_exc(),
                   "elapsed_s": time.perf_counter()-started, "resources": memory.values()}
        (out/(name+"_readiness.json")).write_text(json.dumps(failure, indent=2), encoding="utf-8")
        print(json.dumps(failure), flush=True)
        memory.stop.set()
        return
    signature = hashlib.sha256(json.dumps({"assets": assets, "config": cfg, "mode": mode,
        "code": sha(__file__), "metrics_code": sha(Path(__file__).with_name("metrics.py")),
        "manifest": sha(out/"manifest.jsonl")}, sort_keys=True).encode()).hexdigest()
    db = sqlite3.connect(out/(name+"_results.sqlite"))
    db.executescript("CREATE TABLE IF NOT EXISTS metadata(signature TEXT); CREATE TABLE IF NOT EXISTS predictions(uid TEXT PRIMARY KEY,record TEXT NOT NULL);")
    previous = db.execute("SELECT signature FROM metadata").fetchone()
    if previous and previous[0] != signature:
        raise RuntimeError("Resume signature mismatch; use a new versioned run, never mix results")
    if not previous:
        db.execute("INSERT INTO metadata VALUES(?)", (signature,))
        db.commit()
    import importlib.metadata
    versions = {pkg: importlib.metadata.version(pkg) for pkg in
                ("numpy", "scipy", "soundfile", "sherpa-onnx", "faster-whisper", "ctranslate2", "psutil")}
    readiness = {"model": model, "status": "LOADED_NOT_YET_PROVEN_INFERENCE", "mode": mode,
                 "assets": assets, "load_s": load_s, "signature": signature, "runtime": versions,
                 "python": sys.version, "executable": sys.executable, "threads": cfg["threads"],
                 "resources_after_load": memory.values()}
    (out/(name+"_readiness.json")).write_text(json.dumps(readiness, ensure_ascii=False, indent=2), encoding="utf-8")
    count = reused = success = 0
    with (out/"manifest.jsonl").open(encoding="utf-8") as source:
        for index, line in enumerate(source):
            row = json.loads(line)
            if limit is not None and index >= limit:
                break
            if db.execute("SELECT 1 FROM predictions WHERE uid=?", (row["uid"],)).fetchone():
                reused += 1
                continue
            t0 = time.perf_counter()
            record = {k: row[k] for k in ("uid", "sample_id", "source_audio_sha256", "prepared_sha256", "reference_sha256", "tier", "category", "stratum")}
            record.update(model=model, model_signature=signature, mode=mode, load_s=load_s,
                          first_in_process=count == 0, inference_s=None, raw_transcript=None)
            try:
                path = out/row["prepared_path"]
                if sha(path) != row["prepared_file_sha256"]:
                    raise ValueError("Prepared audio file changed")
                audio = np.load(path, allow_pickle=False)
                if hashlib.sha256(audio.astype("<f4").tobytes()).hexdigest() != row["prepared_sha256"]:
                    raise ValueError("Prepared PCM changed")
                before = time.perf_counter()
                text = recognize(backend, model, audio, index)
                record.update(status="SUCCESS", raw_transcript=text, normalized_transcript=normalize(text),
                              inference_s=time.perf_counter()-before, duration_s=len(audio)/16000)
                record["rtf"] = record["inference_s"]/record["duration_s"]
                success += 1
            except Exception:
                record.update(status="FAILURE", error=traceback.format_exc())
            record.update(wall_s=time.perf_counter()-t0, resources=memory.values())
            db.execute("INSERT INTO predictions VALUES(?,?)", (row["uid"], json.dumps(record, ensure_ascii=False)))
            db.commit()
            count += 1
            if count % 10 == 0 or count <= 3:
                print(json.dumps({"model": model, "completed_new": count, "reused": reused,
                                  "success_new": success, "last_inference_s": record["inference_s"],
                                  "elapsed_s": time.perf_counter()-started}), flush=True)
    with (out/(name+"_predictions.jsonl")).open("w", encoding="utf-8") as target:
        for (raw,) in db.execute("SELECT record FROM predictions ORDER BY uid"):
            target.write(raw+"\n")
    total = db.execute("SELECT COUNT(*) FROM predictions").fetchone()[0]
    successful = db.execute("SELECT COUNT(*) FROM predictions WHERE json_extract(record,'$.status')='SUCCESS'").fetchone()[0]
    readiness.update(status="REAL_INFERENCE_COMPLETED" if successful else "FAILED_NO_SUCCESSFUL_INFERENCE", predictions=total,
                     successful=successful, failed=total-successful,
                     new=count, resumed=reused, elapsed_s=time.perf_counter()-started,
                     resources_final=memory.values())
    (out/(name+"_readiness.json")).write_text(json.dumps(readiness, ensure_ascii=False, indent=2), encoding="utf-8")
    backend.close()
    db.close()
    memory.stop.set()
    print(json.dumps({"model": model, "status": readiness["status"], "predictions": total, "resumed": reused}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--model", choices=["S01", "S02", "PhoWhisper"], required=True)
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--limit", type=int)
    args = parser.parse_args()
    run(args.config, args.model, args.smoke, args.limit)
