"""Automated concurrency and thread-safety tests for native ASR backends (Phase 7C.5.4.4 Work Package B).

Verifies:
1. Native C++ backend concurrency safety across S01, S02, and S06B.
2. Multiple concurrent streaming sessions sharing a single SherpaZipformerStreamingBackend instance.
3. Concurrent transcribe() invocations sharing a single SherpaZipformerOfflineBackend instance.
4. Concurrent transcribe() invocations sharing a single PhoWhisperOfflineBackend instance.
5. Session close / reset during active decoding on another session without deadlock or corruption.
6. Stress test under multi-threaded contention.
"""

from __future__ import annotations

import concurrent.futures
import importlib.util
import json
from pathlib import Path
import threading
import time
from typing import Any, List

import numpy as np
import pytest
from scipy.signal import resample_poly

from ASR import make_speech_segment_audio
from ASR.backends.pho_whisper import PhoWhisperConfig, PhoWhisperOfflineBackend
from ASR.backends.sherpa_offline import (
    ASRBackendClosedError,
    ASRBackendInferenceError,
    SherpaOfflineConfig,
    SherpaZipformerOfflineBackend,
)
from ASR.backends.sherpa_streaming import (
    SherpaZipformerStreamingBackend,
    StreamingASRConfig,
    StreamingChunkProfile,
    StreamingSessionState,
)
from ASR.contracts import ASRRequest, ASRResult
from VAD.pipeline.contracts import VADSegment


# ---------------------------------------------------------------------------
# Fixture & Artifact Helpers
# ---------------------------------------------------------------------------


def _has_s01_streaming() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    repo_root = Path(__file__).resolve().parents[1]
    s01_dir = repo_root / "ASR_Benchmark" / "Models" / "S01_Zipformer_30M" / "streaming"
    return (
        (s01_dir / "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx").is_file()
        and (s01_dir / "config.json").is_file()
    )


def _has_s02_offline() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    repo_root = Path(__file__).resolve().parents[1]
    s02_dir = repo_root / "ASR_Benchmark" / "Models" / "S02_Zipformer_150M"
    return (
        (s02_dir / "encoder-epoch-11-avg-2.int8.onnx").is_file()
        and (s02_dir / "config.json").is_file()
    )


def _has_s06b_phowhisper() -> bool:
    if importlib.util.find_spec("faster_whisper") is None:
        return False
    repo_root = Path(__file__).resolve().parents[1]
    s06b_dir = repo_root / "ASR_Benchmark" / "Models" / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"
    return (s06b_dir / "model.bin").is_file() and (s06b_dir / "config.json").is_file()


def _load_real_speech_fixture(target_sr: int = 16000, duration_s: float = 2.0) -> np.ndarray:
    repo_root = Path(__file__).resolve().parents[1]
    dev_manifest = repo_root / "ASR_Benchmark" / "Dataset" / "manifests" / "dev_manifest.jsonl"
    if dev_manifest.is_file() and importlib.util.find_spec("soundfile") is not None:
        import soundfile as sf

        with dev_manifest.open("r", encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                row = json.loads(line)
                if row.get("category") != "no_speech_control":
                    wav_path = repo_root / "ASR_Benchmark" / row["audio_path"]
                    if wav_path.is_file():
                        data, sr = sf.read(str(wav_path), dtype="float32")
                        if data.ndim > 1:
                            data = data.mean(axis=1)
                        if sr != target_sr:
                            data = resample_poly(data, up=target_sr, down=sr).astype(np.float32)
                        n_samples = int(target_sr * duration_s)
                        peak = float(np.max(np.abs(data))) if data.size > 0 else 0.0
                        if peak > 1.0:
                            data = data / peak
                        return np.ascontiguousarray(data[:n_samples], dtype=np.float32)
    t = np.arange(int(target_sr * duration_s), dtype=np.float32) / float(target_sr)
    return (0.2 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)


# ---------------------------------------------------------------------------
# Test 1: S01 Concurrent Streaming Sessions on Shared Backend
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not _has_s01_streaming(),
    reason="sherpa_onnx or S01 streaming artifacts unavailable",
)
def test_real_s01_streaming_concurrent_sessions_shared_backend() -> None:
    """Verify multiple concurrent streaming sessions safely share one SherpaZipformerStreamingBackend."""
    audio = _load_real_speech_fixture(target_sr=16000, duration_s=1.5)
    config = StreamingASRConfig(
        profile=StreamingChunkProfile.CHUNK32,
        num_threads=1,
        blank_penalty=0.0,
    )

    with SherpaZipformerStreamingBackend(config) as backend:
        num_sessions = 4
        chunk_len = 5120  # 320 ms
        results: list[dict[str, Any]] = [{} for _ in range(num_sessions)]
        errors: list[Exception] = []

        def worker(session_idx: int) -> None:
            try:
                sess_id = f"worker-sess-{session_idx}"
                with backend.create_session(session_id=sess_id, sample_rate=16000) as sess:
                    for offset in range(0, len(audio), chunk_len):
                        chunk = audio[offset : offset + chunk_len]
                        partial = sess.accept_audio_chunk(chunk, first_sample_index=offset)
                        assert partial.is_final is False
                    final_res = sess.finalize()
                    assert final_res.is_final is True
                    results[session_idx] = {
                        "text": final_res.text,
                        "samples": final_res.total_source_samples,
                        "steps": sess.decode_step_count,
                    }
            except Exception as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=worker, args=(i,), name=f"S01-Worker-{i}")
            for i in range(num_sessions)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20.0)
            assert not t.is_alive(), f"Thread {t.name} timed out or deadlocked"

        assert len(errors) == 0, f"Errors in concurrent S01 sessions: {errors}"
        for i in range(num_sessions):
            res = results[i]
            assert "text" in res, f"Session {i} did not finish"
            assert res["samples"] == len(audio)
            assert res["steps"] > 0
            # All sessions got the same audio -> transcripts must match identically
            assert res["text"] == results[0]["text"]


# ---------------------------------------------------------------------------
# Test 2: S02 Concurrent Offline Transcriptions on Shared Backend
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not _has_s02_offline(),
    reason="sherpa_onnx or S02 offline artifacts unavailable",
)
def test_real_s02_offline_concurrent_transcriptions_shared_backend() -> None:
    """Verify concurrent transcribe() calls safely serialize under backend lock in SherpaZipformerOfflineBackend."""
    audio = _load_real_speech_fixture(target_sr=16000, duration_s=1.5)
    config = SherpaOfflineConfig(
        model_variant="S02_OFF_INT8_T4",
        num_threads=1,
        blank_penalty=0.0,
    )

    with SherpaZipformerOfflineBackend(config) as backend:
        num_requests = 4
        results: list[ASRResult] = [None] * num_requests  # type: ignore[list-item]
        errors: list[Exception] = []

        def worker(req_idx: int) -> None:
            try:
                seg_audio = make_speech_segment_audio(
                    waveform=audio,
                    sample_rate=16000,
                    segment=VADSegment(start_time_s=0.0, end_time_s=1.5),
                    segment_id=req_idx,
                )
                req = ASRRequest(segment_audio=seg_audio)
                res = backend.transcribe(req)
                results[req_idx] = res
            except Exception as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=worker, args=(i,), name=f"S02-Worker-{i}")
            for i in range(num_requests)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20.0)
            assert not t.is_alive(), f"Thread {t.name} timed out or deadlocked"

        assert len(errors) == 0, f"Errors in concurrent S02 requests: {errors}"
        assert backend.inference_call_count == num_requests
        for i in range(num_requests):
            assert results[i] is not None
            assert results[i].segment_id == i
            assert len(results[i].text) > 0
            assert results[i].text == results[0].text


# ---------------------------------------------------------------------------
# Test 3: S06B Concurrent Offline Transcriptions on Shared Backend
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not _has_s06b_phowhisper(),
    reason="faster_whisper or PhoWhisper artifacts unavailable",
)
def test_real_s06b_phowhisper_concurrent_transcriptions_shared_backend() -> None:
    """Verify concurrent transcribe() calls safely serialize under backend lock in PhoWhisperOfflineBackend."""
    audio = _load_real_speech_fixture(target_sr=16000, duration_s=1.5)
    config = PhoWhisperConfig(
        num_threads=2,
        beam_size=1,
    )

    with PhoWhisperOfflineBackend(config) as backend:
        num_requests = 3
        results: list[ASRResult] = [None] * num_requests  # type: ignore[list-item]
        errors: list[Exception] = []

        def worker(req_idx: int) -> None:
            try:
                seg_audio = make_speech_segment_audio(
                    waveform=audio,
                    sample_rate=16000,
                    segment=VADSegment(start_time_s=0.0, end_time_s=1.5),
                    segment_id=req_idx,
                )
                req = ASRRequest(segment_audio=seg_audio)
                res = backend.transcribe(req)
                results[req_idx] = res
            except Exception as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=worker, args=(i,), name=f"S06B-Worker-{i}")
            for i in range(num_requests)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30.0)
            assert not t.is_alive(), f"Thread {t.name} timed out or deadlocked"

        assert len(errors) == 0, f"Errors in concurrent S06B requests: {errors}"
        for i in range(num_requests):
            assert results[i] is not None
            assert results[i].segment_id == i
            assert results[i].text == results[0].text


# ---------------------------------------------------------------------------
# Test 4: S01 Session Close & Reset Concurrently With Active Decoding
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not _has_s01_streaming(),
    reason="sherpa_onnx or S01 streaming artifacts unavailable",
)
def test_real_s01_streaming_close_and_reset_during_active_decoding() -> None:
    """Verify that creating, resetting, or closing a session while another session is actively decoding does not deadlock."""
    audio = _load_real_speech_fixture(target_sr=16000, duration_s=1.5)
    config = StreamingASRConfig(
        profile=StreamingChunkProfile.CHUNK32,
        num_threads=1,
    )

    with SherpaZipformerStreamingBackend(config) as backend:
        stop_flag = threading.Event()
        errors: list[Exception] = []
        chunk = audio[:1600]

        def heavy_streamer() -> None:
            try:
                sess = backend.create_session(session_id="heavy-streamer", sample_rate=16000)
                step = 0
                while not stop_flag.is_set() and step < 30:
                    sess.accept_audio_chunk(chunk, first_sample_index=step * 1600)
                    step += 1
                    time.sleep(0.005)
                sess.finalize()
                sess.close()
            except Exception as exc:
                errors.append(exc)

        def session_churner() -> None:
            try:
                for i in range(10):
                    sess = backend.create_session(session_id=f"churn-{i}", sample_rate=16000)
                    sess.accept_audio_chunk(chunk, first_sample_index=0)
                    if i % 2 == 0:
                        sess.reset()
                    sess.close()
                    time.sleep(0.010)
            except Exception as exc:
                errors.append(exc)

        t1 = threading.Thread(target=heavy_streamer, name="HeavyStreamer")
        t2 = threading.Thread(target=session_churner, name="Churner")

        t1.start()
        t2.start()

        t2.join(timeout=15.0)
        stop_flag.set()
        t1.join(timeout=15.0)

        assert not t1.is_alive(), "Heavy streamer deadlocked"
        assert not t2.is_alive(), "Churner deadlocked"
        assert len(errors) == 0, f"Errors encountered during churn: {errors}"
