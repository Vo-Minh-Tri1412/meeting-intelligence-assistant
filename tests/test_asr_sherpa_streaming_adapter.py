"""Automated unit and smoke tests for Checkpoint 7C.2: Native S01 Zipformer Streaming Adapter.

Covers:
    A. Artifact resolution, SHA-256 provenance, precision metadata, and cross-profile mix-up guards.
    B. Session lifecycle (create, accept, decode-when-ready, partial, finalize, idempotent re-finalize, reset, close).
    C. Audio continuity and stateful 8 kHz -> 16 kHz polyphase resampling (exact parity with whole-waveform resample_poly).
    D. Partial/final transcript snapshot semantics, revision tracking, error separation, and projection compatibility.
    E. Multi-session isolation, thread configuration, and resource release.
    F. Isolated real-model smoke test for both Chunk 16 and Chunk 32 profiles on CPU.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import pytest
from scipy.signal import resample_poly

from ASR import (
    ASRBackendClosedError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    ASRResultProjector,
    ASRStreamSessionStateError,
    STREAMING_PROFILE_SPECS,
    SherpaZipformerStreamingBackend,
    SherpaZipformerStreamingSession,
    StatefulResampler8kTo16k,
    StreamingASRBackendProtocol,
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingASRSessionProtocol,
    StreamingChunkProfile,
    StreamingSessionState,
    make_speech_segment_audio,
    resolve_sherpa_streaming_model_paths,
)
from VAD.pipeline.contracts import VADSegment
from VAD.pipeline.ingest import SampleDiscontinuityError


# ---------------------------------------------------------------------------
# Helpers & Deterministic Fake Sherpa-ONNX OnlineRecognizer
# ---------------------------------------------------------------------------


def create_dummy_s01_streaming_dir(tmp_path: Path) -> Path:
    """Create a temporary directory with dummy Chunk 16 and Chunk 32 .fp16.onnx files and plain-text tokens."""
    stream_dir = tmp_path / "S01_Zipformer_30M" / "streaming"
    stream_dir.mkdir(parents=True, exist_ok=True)

    for tag in (16, 32):
        for part in ("encoder", "decoder", "joiner"):
            fname = f"{part}-epoch-31-avg-11-chunk-{tag}-left-128.fp16.onnx"
            (stream_dir / fname).write_bytes(f"DUMMY_ONNX_{part}_CHUNK_{tag}".encode("utf-8"))

    tokens_content = "<blk> 0\n<sos/eos> 1\n<unk> 2\n\u2581XIN 3\n\u2581CH\u00c0O 4\n"
    (stream_dir / "config.json").write_text(tokens_content, encoding="utf-8")
    return stream_dir


class FakeOnlineStream:
    """Deterministic fake for sherpa_onnx.OnlineStream."""

    def __init__(self, stream_id: int, ready_chunk_samples: int = 5120) -> None:
        self.stream_id = stream_id
        self.ready_chunk_samples = ready_chunk_samples
        self.accepted_samples_total: int = 0
        self.unconsumed_samples: int = 0
        self.accepted_sample_rates: list[int] = []
        self.accepted_chunks: list[np.ndarray] = []
        self.is_input_finished: bool = False
        self.decode_steps: int = 0
        self.current_text: str = ""

    def accept_waveform(self, sample_rate: int, waveform: np.ndarray) -> None:
        self.accepted_sample_rates.append(sample_rate)
        arr = np.asarray(waveform, dtype=np.float32).copy()
        self.accepted_chunks.append(arr)
        self.accepted_samples_total += int(arr.size)
        self.unconsumed_samples += int(arr.size)

    def input_finished(self) -> None:
        self.is_input_finished = True


class FakeOnlineRecognizer:
    """Deterministic fake for sherpa_onnx.OnlineRecognizer."""

    def __init__(
        self,
        init_kwargs: dict[str, Any],
        *,
        ready_chunk_samples: int = 5120,
        step_snapshots: list[str] | None = None,
        tail_snapshot: str = "xin chào buổi sáng",
        fail_on_decode: bool = False,
        fail_on_get_result: bool = False,
    ) -> None:
        self.init_kwargs = dict(init_kwargs)
        self.ready_chunk_samples = ready_chunk_samples
        self.step_snapshots = (
            list(step_snapshots)
            if step_snapshots is not None
            else ["xin", "xin chào", "xin chào buổi"]
        )
        self.tail_snapshot = tail_snapshot
        self.fail_on_decode = fail_on_decode
        self.fail_on_get_result = fail_on_get_result
        self.created_streams: list[FakeOnlineStream] = []

    def create_stream(self) -> FakeOnlineStream:
        s = FakeOnlineStream(
            stream_id=len(self.created_streams),
            ready_chunk_samples=self.ready_chunk_samples,
        )
        self.created_streams.append(s)
        return s

    def is_ready(self, stream: FakeOnlineStream) -> bool:
        return stream.unconsumed_samples >= self.ready_chunk_samples

    def decode_stream(self, stream: FakeOnlineStream) -> None:
        if self.fail_on_decode:
            raise RuntimeError("Simulated OnlineRecognizer decode_stream failure")
        stream.unconsumed_samples -= self.ready_chunk_samples
        idx = stream.decode_steps
        stream.decode_steps += 1
        if stream.is_input_finished:
            stream.current_text = self.tail_snapshot
        elif idx < len(self.step_snapshots):
            stream.current_text = self.step_snapshots[idx]
        elif self.step_snapshots:
            stream.current_text = self.step_snapshots[-1]

    def get_result(self, stream: FakeOnlineStream) -> str:
        if self.fail_on_get_result:
            raise RuntimeError("Simulated OnlineRecognizer get_result failure")
        return stream.current_text


# ===========================================================================
# A. ARTIFACT & CONFIGURATION TESTS
# ===========================================================================


def test_chunk16_and_chunk32_artifact_resolution_and_provenance(tmp_path: Path) -> None:
    stream_dir = create_dummy_s01_streaming_dir(tmp_path)

    # 1. Chunk 32 resolves exact chunk-32 triplet
    cfg_32 = StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, model_dir=stream_dir)
    meta_32 = resolve_sherpa_streaming_model_paths(cfg_32)
    assert meta_32.profile == StreamingChunkProfile.CHUNK32
    assert meta_32.chunk_tag == 32
    assert meta_32.nominal_chunk_ms == pytest.approx(640.0)
    assert meta_32.right_context_ms == pytest.approx(130.0)
    assert meta_32.encoder_path.name == "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx"
    assert meta_32.decoder_path.name == "decoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx"
    assert meta_32.joiner_path.name == "joiner-epoch-31-avg-11-chunk-32-left-128.fp16.onnx"
    assert meta_32.tokens_path.name == "config.json"
    assert meta_32.weight_precision == "fp16"
    assert meta_32.io_tensor_precision == "float32"
    # Dummy test files have different SHA-256 than Round 1 benchmark
    assert meta_32.matches_round1_benchmark_artifacts is False

    # 2. Chunk 16 resolves exact chunk-16 triplet
    cfg_16 = StreamingASRConfig(profile="chunk16", model_dir=stream_dir)
    meta_16 = resolve_sherpa_streaming_model_paths(cfg_16)
    assert meta_16.profile == StreamingChunkProfile.CHUNK16
    assert meta_16.chunk_tag == 16
    assert meta_16.nominal_chunk_ms == pytest.approx(320.0)
    assert meta_16.right_context_ms == pytest.approx(130.0)
    assert meta_16.encoder_path.name == "encoder-epoch-31-avg-11-chunk-16-left-128.fp16.onnx"
    assert meta_16.decoder_path.name == "decoder-epoch-31-avg-11-chunk-16-left-128.fp16.onnx"
    assert meta_16.joiner_path.name == "joiner-epoch-31-avg-11-chunk-16-left-128.fp16.onnx"

    # 3. Real repository artifacts verify SHA-256 provenance against Round 1 benchmark
    repo_root = Path(__file__).resolve().parents[1]
    real_s01_dir = repo_root / "ASR_Benchmark" / "Models" / "S01_Zipformer_30M" / "streaming"
    if real_s01_dir.exists():
        real_meta_32 = resolve_sherpa_streaming_model_paths(
            StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32)
        )
        assert real_meta_32.matches_round1_benchmark_artifacts is True
        assert real_meta_32.encoder_sha256_prefix == "49577079b22ace4a"
        assert real_meta_32.decoder_sha256_prefix == "12274189a3ef6389"
        assert real_meta_32.joiner_sha256_prefix == "54f469ec6841deca"

        real_meta_16 = resolve_sherpa_streaming_model_paths(
            StreamingASRConfig(profile=StreamingChunkProfile.CHUNK16)
        )
        assert real_meta_16.matches_round1_benchmark_artifacts is True
        assert real_meta_16.encoder_sha256_prefix == "c15ee636e2f89ce8"
        assert real_meta_16.decoder_sha256_prefix == "12274189a3ef6389"
        assert real_meta_16.joiner_sha256_prefix == "54f469ec6841deca"


def test_cross_profile_mixup_and_invalid_artifacts_rejected(tmp_path: Path) -> None:
    stream_dir = create_dummy_s01_streaming_dir(tmp_path)

    # Attempt to pass chunk-32 encoder into a CHUNK16 backend configuration
    with pytest.raises(ASRBackendInitializationError, match="Cross-profile model file mix-up"):
        resolve_sherpa_streaming_model_paths(
            StreamingASRConfig(
                profile=StreamingChunkProfile.CHUNK16,
                model_dir=stream_dir,
                encoder_path=stream_dir / "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx",
            )
        )

    # Missing file raises ASRBackendInitializationError
    with pytest.raises(ASRBackendInitializationError, match="Missing encoder ONNX file"):
        resolve_sherpa_streaming_model_paths(
            StreamingASRConfig(
                profile=StreamingChunkProfile.CHUNK32,
                model_dir=tmp_path / "nonexistent",
            )
        )

    # JSON tokens file raises ASRBackendInitializationError
    bad_dir = create_dummy_s01_streaming_dir(tmp_path / "bad_tokens")
    (bad_dir / "config.json").write_text('{"vocab": 2000}', encoding="utf-8")
    with pytest.raises(ASRBackendInitializationError, match="appears to be JSON"):
        resolve_sherpa_streaming_model_paths(
            StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, model_dir=bad_dir)
        )


# ===========================================================================
# B. SESSION LIFECYCLE & TRANSCRIPT SEMANTICS TESTS
# ===========================================================================


def test_session_lifecycle_decode_when_ready_and_snapshot_semantics(tmp_path: Path) -> None:
    stream_dir = create_dummy_s01_streaming_dir(tmp_path)
    created_recognizers: list[FakeOnlineRecognizer] = []

    def factory(**kwargs: Any) -> FakeOnlineRecognizer:
        # Ready every 5120 samples (320 ms at 16 kHz)
        rec = FakeOnlineRecognizer(
            kwargs,
            ready_chunk_samples=5120,
            step_snapshots=["xin", "xin chào", "xin chào"],  # Note duplicate snapshot at step 2->3
            tail_snapshot="xin chào việt nam",
        )
        created_recognizers.append(rec)
        return rec

    backend = SherpaZipformerStreamingBackend(
        StreamingASRConfig(
            profile=StreamingChunkProfile.CHUNK16,
            model_dir=stream_dir,
            num_threads=2,
            blank_penalty=0.25,
        ),
        recognizer_factory=factory,
    )
    assert isinstance(backend, StreamingASRBackendProtocol)
    assert backend.recognizer_init_kwargs["num_threads"] == 2
    assert backend.recognizer_init_kwargs["blank_penalty"] == pytest.approx(0.25)

    session = backend.create_session(session_id="utt-001", sample_rate=16000, start_sample=16000)
    assert isinstance(session, StreamingASRSessionProtocol)
    assert session.state == StreamingSessionState.ACTIVE
    assert backend.active_session_count == 1

    # Initial partial before any audio is empty with sequence_number=0, revision=0
    p0 = session.get_partial_result()
    assert p0.text == ""
    assert p0.is_final is False
    assert p0.sequence_number == 0
    assert p0.revision == 0
    assert p0.stream_start_time_s == pytest.approx(1.0)
    assert p0.processed_duration_s == pytest.approx(0.0)

    # 1. Feed 2,000 samples (< 5,120 ready threshold) -> accepted, NOT decoded yet, partial remains ""
    chunk1 = np.full(2000, 0.1, dtype=np.float32)
    p1 = session.accept_audio_chunk(chunk1, first_sample_index=16000)
    assert p1.text == ""
    assert p1.is_final is False
    assert p1.sequence_number == 1
    assert p1.revision == 0
    assert session.decode_step_count == 0
    assert p1.total_source_samples == 2000
    assert p1.next_sample_index == 18000

    # 2. Feed 3,120 samples (total = 5,120 -> 1 decode step ready) -> snapshot becomes "xin", revision=1
    chunk2 = np.full(3120, 0.1, dtype=np.float32)
    p2 = session.accept_audio_chunk(chunk2, first_sample_index=18000)
    assert p2.text == "xin"
    assert p2.sequence_number == 2
    assert p2.revision == 1
    assert session.decode_step_count == 1

    # 3. Feed 5,120 samples (2nd decode step ready) -> snapshot is "xin chào" (NOT "xinxin chào"!), revision=2
    chunk3 = np.full(5120, 0.1, dtype=np.float32)
    p3 = session.accept_audio_chunk(chunk3, first_sample_index=21120)
    assert p3.text == "xin chào"
    assert p3.sequence_number == 3
    assert p3.revision == 2
    assert session.decode_step_count == 2

    # 4. Feed 5,120 samples (3rd decode step ready, same text "xin chào") -> revision stays 2!
    chunk4 = np.full(5120, 0.1, dtype=np.float32)
    p4 = session.accept_audio_chunk(chunk4, first_sample_index=26240)
    assert p4.text == "xin chào"
    assert p4.sequence_number == 4
    assert p4.revision == 2
    assert session.decode_step_count == 3

    # 5. Finalize: flushes tail_pad_s (0.50s = 8,000 samples for CHUNK16), calls input_finished, decodes tail
    final_res = session.finalize()
    assert isinstance(final_res, StreamingASRFinalResult)
    assert final_res.is_final is True
    assert final_res.text == "xin chào việt nam"
    assert final_res.sequence_number == 4
    assert final_res.revision == 3
    assert final_res.words is None
    assert final_res.has_word_timestamps is False
    # Crucial check: total_source_samples and processed_duration_s exclude the 0.50s tail padding!
    assert final_res.total_source_samples == 15360
    assert final_res.total_model_samples == 15360
    assert final_res.start_sample == 16000
    assert final_res.end_sample == 31360
    assert final_res.stream_start_time_s == pytest.approx(1.0)
    assert final_res.stream_end_time_s == pytest.approx(1.96)
    assert final_res.processed_duration_s == pytest.approx(0.96)

    # 6. Projection compatibility with existing contracts
    projected_direct = final_res.to_projected_asr_result(segment_id=5)
    assert projected_direct.segment_id == 5
    assert projected_direct.text == "xin chào việt nam"
    assert projected_direct.words is None
    assert projected_direct.crop_start_time_s == pytest.approx(1.0)
    assert projected_direct.crop_end_time_s == pytest.approx(1.96)

    full_wave = np.zeros(32000, dtype=np.float32)
    seg_audio = make_speech_segment_audio(
        full_wave, 16000, VADSegment(1.0, 1.96), segment_id=5, pre_roll_ms=0.0, post_roll_ms=0.0
    )
    proj_via_projector = ASRResultProjector().project(final_res.to_asr_result(segment_id=5), seg_audio)
    assert proj_via_projector.text == "xin chào việt nam"
    assert proj_via_projector.words is None

    # 7. Repeated finalize() is idempotent and does not re-decode
    steps_before_repeat = session.decode_step_count
    final_res_again = session.finalize()
    assert final_res_again == final_res
    assert session.decode_step_count == steps_before_repeat

    # 8. Accepting audio after finalize() raises ASRStreamSessionStateError
    with pytest.raises(ASRStreamSessionStateError, match="finalized session"):
        session.accept_audio_chunk(chunk1)

    # 9. Reset clears all state and creates a fresh underlying stream without leaking prior state
    session.reset(sample_rate=16000, start_sample=0)
    assert session.state == StreamingSessionState.ACTIVE
    assert session.total_source_samples == 0
    assert session.sequence_number == 0
    assert session.revision == 0
    assert session.get_partial_result().text == ""
    assert len(created_recognizers[0].created_streams) == 2

    # 10. Close session and backend
    session.close()
    assert session.is_closed is True
    assert backend.active_session_count == 0
    with pytest.raises(ASRBackendClosedError, match="closed"):
        session.accept_audio_chunk(chunk1)

    backend.close()
    assert backend.is_closed is True
    with pytest.raises(ASRBackendClosedError, match="closed"):
        backend.create_session()


# ===========================================================================
# C. STATEFUL 8 kHz -> 16 kHz RESAMPLING & CONTINUITY TESTS (Section 6)
# ===========================================================================


def test_stateful_resampler_8k_to_16k_exact_equivalence_and_accounting() -> None:
    rng = np.random.default_rng(2026)
    # 1.234 seconds at 8 kHz = 9,872 samples
    full_8k = (
        0.35 * np.sin(2.0 * np.pi * 310.0 * np.arange(9872) / 8000.0)
        + 0.15 * rng.uniform(-1.0, 1.0, size=9872)
    ).astype(np.float32)
    original_copy = full_8k.copy()

    # Reference whole-waveform scipy.signal.resample_poly(up=2, down=1)
    ref_16k = np.ascontiguousarray(resample_poly(full_8k, up=2, down=1), dtype=np.float32)
    assert ref_16k.shape == (19744,)

    # Test 1: Resampling complete waveform in one operation + flush
    resampler_single = StatefulResampler8kTo16k()
    out_single_body = resampler_single.process_chunk(full_8k)
    assert out_single_body.shape == (2 * (9872 - 10),)
    assert resampler_single.pending_samples_8k == 10
    out_single_tail = resampler_single.flush()
    assert out_single_tail.shape == (20,)
    assert resampler_single.pending_samples_8k == 0
    assert resampler_single.total_input_samples == 9872
    assert resampler_single.total_output_samples == 19744
    out_single_full = np.concatenate([out_single_body, out_single_tail])
    assert np.array_equal(out_single_full, ref_16k)

    # Test 2: Equal-sized packets (160 samples = 20 ms at 8 kHz)
    resampler_equal = StatefulResampler8kTo16k()
    equal_chunks_out: list[np.ndarray] = []
    for start in range(0, len(full_8k), 160):
        pkt = full_8k[start : start + 160]
        equal_chunks_out.append(resampler_equal.process_chunk(pkt))
        assert resampler_equal.pending_samples_8k <= 10
    equal_chunks_out.append(resampler_equal.flush())
    out_equal_full = np.concatenate(equal_chunks_out)
    assert out_equal_full.shape == (19744,)
    assert np.array_equal(out_equal_full, ref_16k)

    # Test 3: Irregular packet sizes (including 1-sample, 3-sample, prime-sized packets < 10 lookahead)
    resampler_irreg = StatefulResampler8kTo16k()
    irreg_chunks_out: list[np.ndarray] = []
    step_pattern = [1, 3, 5, 1, 7, 13, 2, 64, 199, 512, 17, 1, 400]
    cursor = 0
    step_idx = 0
    while cursor < len(full_8k):
        step = step_pattern[step_idx % len(step_pattern)]
        step_idx += 1
        pkt = full_8k[cursor : cursor + step]
        cursor += len(pkt)
        irreg_chunks_out.append(resampler_irreg.process_chunk(pkt))
        assert resampler_irreg.pending_samples_8k <= 10
    irreg_chunks_out.append(resampler_irreg.flush())
    out_irreg_full = np.concatenate(irreg_chunks_out)
    assert out_irreg_full.shape == (19744,)
    assert np.array_equal(out_irreg_full, ref_16k)

    # Verify input array was never mutated
    assert np.array_equal(full_8k, original_copy)


def test_streaming_session_8khz_continuity_sample_rate_lock_and_validation(tmp_path: Path) -> None:
    stream_dir = create_dummy_s01_streaming_dir(tmp_path)
    created_recognizers: list[FakeOnlineRecognizer] = []

    def factory(**kwargs: Any) -> FakeOnlineRecognizer:
        rec = FakeOnlineRecognizer(kwargs, ready_chunk_samples=3200)
        created_recognizers.append(rec)
        return rec

    backend = SherpaZipformerStreamingBackend(
        StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, model_dir=stream_dir),
        recognizer_factory=factory,
    )
    sess_8k = backend.create_session(session_id="s-8k", sample_rate=8000, start_sample=0)

    # Feed 3 chunks of 800 samples at 8 kHz (100 ms each = 300 ms total = 2,400 samples @ 8 kHz)
    c1 = np.full(800, 0.2, dtype=np.float32)
    c2 = np.full(800, 0.2, dtype=np.float32)
    c3 = np.full(800, 0.2, dtype=np.float32)

    sess_8k.accept_audio_chunk(c1, sample_rate=8000, first_sample_index=0)
    sess_8k.accept_audio_chunk(c2, sample_rate=8000, first_sample_index=800)

    # Attempt to change sample_rate mid-session (8000 -> 16000) must fail without mutating state
    with pytest.raises(ValueError, match="Cannot change sample_rate within active session"):
        sess_8k.accept_audio_chunk(c3, sample_rate=16000, first_sample_index=1600)
    assert sess_8k.next_sample_index == 1600

    # Attempt discontinuous first_sample_index (gap or overlap) must raise SampleDiscontinuityError
    with pytest.raises(SampleDiscontinuityError, match="gap"):
        sess_8k.accept_audio_chunk(c3, sample_rate=8000, first_sample_index=1700)
    with pytest.raises(SampleDiscontinuityError, match="overlap"):
        sess_8k.accept_audio_chunk(c3, sample_rate=8000, first_sample_index=1500)
    assert sess_8k.next_sample_index == 1600

    # Non-finite values and bad shapes rejected without mutating state
    bad_nan = c3.copy()
    bad_nan[0] = np.nan
    with pytest.raises(ValueError, match="NaN or Inf"):
        sess_8k.accept_audio_chunk(bad_nan, first_sample_index=1600)
    with pytest.raises(ValueError, match="1-D mono array"):
        sess_8k.accept_audio_chunk(np.zeros((2, 400), dtype=np.float32), first_sample_index=1600)
    assert sess_8k.next_sample_index == 1600

    # Valid 3rd chunk succeeds
    sess_8k.accept_audio_chunk(c3, sample_rate=8000, first_sample_index=1600)
    # Before finalize, 2,400 samples @ 8 kHz minus 10 lookahead = 2,390 * 2 = 4,780 model samples @ 16 kHz
    assert sess_8k.total_source_samples == 2400
    assert sess_8k.total_model_samples == 4780

    # Finalize flushes the 10 lookahead samples -> 20 model samples, so total_model_samples == 4,800 (2 * 2,400)
    fin = sess_8k.finalize()
    assert fin.total_source_samples == 2400
    assert fin.total_model_samples == 4800
    assert fin.processed_duration_s == pytest.approx(0.300)


# ===========================================================================
# D & E. MULTI-SESSION ISOLATION & RUNTIME ERROR HANDLING TESTS
# ===========================================================================


def test_independent_multi_session_isolation_and_error_separation(tmp_path: Path) -> None:
    stream_dir = create_dummy_s01_streaming_dir(tmp_path)

    backend = SherpaZipformerStreamingBackend(
        StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, model_dir=stream_dir),
        recognizer_factory=lambda **kw: FakeOnlineRecognizer(
            kw,
            ready_chunk_samples=1600,
            step_snapshots=["alpha", "alpha beta"],
            tail_snapshot="alpha beta gamma",
        ),
    )

    s1 = backend.create_session(session_id="sess-1", sample_rate=16000)
    s2 = backend.create_session(session_id="sess-2", sample_rate=8000)
    assert backend.active_session_count == 2

    # Advance s1 by two chunks, s2 by one chunk
    s1.accept_audio_chunk(np.zeros(1600, dtype=np.float32))
    s1.accept_audio_chunk(np.zeros(1600, dtype=np.float32))
    s2.accept_audio_chunk(np.zeros(810, dtype=np.float32))

    assert s1.get_partial_result().text == "alpha beta"
    assert s2.get_partial_result().text == "alpha"

    # Resetting s1 does not affect s2
    s1.reset()
    assert s1.get_partial_result().text == ""
    assert s2.get_partial_result().text == "alpha"

    fin2 = s2.finalize()
    assert fin2.text == "alpha beta gamma"
    assert s1.state == StreamingSessionState.ACTIVE

    # Runtime inference failure puts session in ERRORED state and is never masked as empty transcript
    backend_err = SherpaZipformerStreamingBackend(
        StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, model_dir=stream_dir),
        recognizer_factory=lambda **kw: FakeOnlineRecognizer(
            kw, ready_chunk_samples=1600, fail_on_decode=True
        ),
    )
    s_err = backend_err.create_session(session_id="sess-err", sample_rate=16000)
    with pytest.raises(ASRBackendInferenceError, match="streaming inference failed"):
        s_err.accept_audio_chunk(np.zeros(1600, dtype=np.float32))
    assert s_err.state == StreamingSessionState.ERRORED
    with pytest.raises(ASRStreamSessionStateError, match="ERRORED"):
        s_err.finalize()


# ===========================================================================
# F. REAL-MODEL SMOKE TEST FOR CHUNK 16 AND CHUNK 32 ON CPU
# ===========================================================================


def _has_sherpa_and_s01_streaming_artifacts() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    repo_root = Path(__file__).resolve().parents[1]
    s01_dir = repo_root / "ASR_Benchmark" / "Models" / "S01_Zipformer_30M" / "streaming"
    return (
        (s01_dir / "encoder-epoch-31-avg-11-chunk-16-left-128.fp16.onnx").is_file()
        and (s01_dir / "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx").is_file()
        and (s01_dir / "config.json").is_file()
    )


def _load_real_speech_fixture_16k() -> np.ndarray:
    """Load one short existing benchmark speech audio fixture (or fallback tone if unavailable)."""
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
                        if sr != 16000:
                            data = resample_poly(data, up=16000, down=sr).astype(np.float32)
                        peak = float(np.max(np.abs(data))) if data.size > 0 else 0.0
                        if peak > 1.0:
                            data = data / peak
                        return np.ascontiguousarray(data[: 16000 * 3], dtype=np.float32)
    t = np.arange(16000 * 2, dtype=np.float32) / 16000.0
    return (0.2 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)


@pytest.mark.skipif(
    not _has_sherpa_and_s01_streaming_artifacts(),
    reason="sherpa_onnx or S01_Zipformer_30M/streaming artifacts not available in current interpreter",
)
def test_real_s01_streaming_chunk16_and_chunk32_smoke_test() -> None:
    """Smoke test initializing both Chunk 16 and Chunk 32 real ONNX models and streaming a fixture."""
    speech_16k = _load_real_speech_fixture_16k()

    for profile in (StreamingChunkProfile.CHUNK16, StreamingChunkProfile.CHUNK32):
        with SherpaZipformerStreamingBackend(
            StreamingASRConfig(profile=profile, num_threads=1, blank_penalty=0.0)
        ) as backend:
            assert backend.artifact_metadata.matches_round1_benchmark_artifacts is True
            assert backend.artifact_metadata.weight_precision == "fp16"

            with backend.create_session(session_id=f"smoke-{profile.name}", sample_rate=16000) as sess:
                chunk_len = 5120  # 320 ms at 16 kHz
                last_partial: StreamingASRPartialResult | None = None
                for start in range(0, len(speech_16k), chunk_len):
                    pkt = speech_16k[start : start + chunk_len]
                    last_partial = sess.accept_audio_chunk(pkt, first_sample_index=start)
                    assert isinstance(last_partial.text, str)
                    assert last_partial.is_final is False

                final_res = sess.finalize()
                assert isinstance(final_res, StreamingASRFinalResult)
                assert final_res.is_final is True
                assert isinstance(final_res.text, str)
                assert len(final_res.text) > 0
                assert final_res.words is None
                assert final_res.total_source_samples == len(speech_16k)
                assert sess.decode_step_count > 0
