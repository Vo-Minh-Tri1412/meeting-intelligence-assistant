"""Automated unit and smoke tests for Checkpoint 7C.1: Sherpa Zipformer Offline Adapter.

Covers:
    1. Audio preparation and 8 kHz -> 16 kHz resampling (ASR/audio_utils.py, Condition C-03).
    2. Short-input guard (< 100 ms at 8 kHz and 16 kHz, Condition C-02).
    3. Backend contract (ASRBackendProtocol, ASRTranscriptionService, ASRResultProjector, Condition C-01 & C-04).
    4. Configuration, blank_penalty (0.0 default vs 0.25 configurable, Condition C-05),
       num_threads (Condition C-07), licensing metadata (Condition C-08), error handling, and lifecycle.
    5. Isolated real-model smoke test (executed when sherpa_onnx and S02 artifacts are present).
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import pytest
from scipy.signal import resample_poly

from meeting_audio.asr import (
    DEFAULT_OFFLINE_MIN_DURATION_S,
    EMPIRICALLY_PROBED_SHORT_INPUT_MODELS,
    MODEL_TARGET_SAMPLE_RATE,
    ASRBackendClosedError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    ASRBackendProtocol,
    ASRRequest,
    ASRResult,
    ASRResultProjector,
    ASRTranscriptionService,
    PreparedASRAudio,
    ProjectedASRResult,
    SherpaOfflineConfig,
    SherpaZipformerOfflineBackend,
    SpeechSegmentAudio,
    compute_min_samples,
    is_short_segment_audio,
    prepare_audio_for_asr,
    resample_waveform_to_16k,
    resolve_sherpa_offline_model_paths,
    validate_segment_audio,
)
from meeting_audio.paths import models_root, project_root
from meeting_audio.vad.pipeline.contracts import VADSegment

# ---------------------------------------------------------------------------
# Helpers & Fake Sherpa-ONNX Recognizer for Deterministic Unit Tests
# ---------------------------------------------------------------------------


def make_segment_of_exact_samples(
    num_samples: int,
    sample_rate: int = 16000,
    *,
    segment_id: int = 1,
    offset_samples: int = 1600,
    freq_hz: float = 220.0,
) -> SpeechSegmentAudio:
    """Create a valid SpeechSegmentAudio whose cropped waveform has exactly ``num_samples`` samples."""
    total_samples = offset_samples + num_samples + offset_samples
    t = np.arange(total_samples, dtype=np.float64) / float(sample_rate)
    full_waveform = (0.25 * np.sin(2.0 * np.pi * freq_hz * t)).astype(np.float32)

    crop_start_sample = offset_samples
    crop_end_sample = offset_samples + num_samples
    crop_start_s = crop_start_sample / float(sample_rate)
    crop_end_s = crop_end_sample / float(sample_rate)

    # Place the VADSegment strictly inside or equal to the crop bounds
    vad_seg = VADSegment(start_time_s=crop_start_s, end_time_s=crop_end_s)
    return SpeechSegmentAudio(
        segment_id=segment_id,
        segment=vad_seg,
        crop_start_sample=crop_start_sample,
        crop_end_sample=crop_end_sample,
        crop_start_time_s=crop_start_s,
        crop_end_time_s=crop_end_s,
        sample_rate=sample_rate,
        waveform=full_waveform[crop_start_sample:crop_end_sample].copy(),
    )


def create_dummy_model_dir(tmp_path: Path, variant: str = "S02_OFF_INT8_T4") -> Path:
    """Create a temporary directory containing valid non-empty dummy ONNX files and plain-text tokens."""
    model_dir = tmp_path / variant
    model_dir.mkdir(parents=True, exist_ok=True)

    if variant == "S02_OFF_INT8_T4":
        filenames = (
            "encoder-epoch-11-avg-2.int8.onnx",
            "decoder-epoch-11-avg-2.int8.onnx",
            "joiner-epoch-11-avg-2.int8.onnx",
        )
    elif variant == "S02_OFF_FP32":
        filenames = (
            "encoder-epoch-11-avg-2.onnx",
            "decoder-epoch-11-avg-2.onnx",
            "joiner-epoch-11-avg-2.onnx",
        )
    elif variant == "S01_OFF_INT8":
        filenames = (
            "encoder-epoch-20-avg-10.int8.onnx",
            "decoder-epoch-20-avg-10.int8.onnx",
            "joiner-epoch-20-avg-10.int8.onnx",
        )
    else:
        filenames = (
            "encoder-epoch-20-avg-10.onnx",
            "decoder-epoch-20-avg-10.onnx",
            "joiner-epoch-20-avg-10.onnx",
        )

    for fname in filenames:
        (model_dir / fname).write_bytes(b"DUMMY_ONNX_BINARY_PAYLOAD")

    tokens_content = "<blk> 0\n<sos/eos> 1\n<unk> 2\n\u2581xin 3\n\u2581ch\u00e0o 4\n"
    (model_dir / "config.json").write_text(tokens_content, encoding="utf-8")
    return model_dir


class FakeSherpaResult:
    def __init__(self, text: str) -> None:
        self.text = text


class FakeSherpaStream:
    def __init__(self, transcript_text: str, *, fail_on_accept: bool = False) -> None:
        self._transcript_text = transcript_text
        self._fail_on_accept = fail_on_accept
        self.accepted_sample_rate: int | None = None
        self.accepted_waveform: np.ndarray | None = None
        self.decoded: bool = False
        self.result: FakeSherpaResult | None = None

    def accept_waveform(self, sample_rate: int, waveform: np.ndarray) -> None:
        if self._fail_on_accept:
            raise RuntimeError("Simulated accept_waveform failure")
        self.accepted_sample_rate = sample_rate
        self.accepted_waveform = waveform.copy()

    def mark_decoded(self) -> None:
        self.decoded = True
        self.result = FakeSherpaResult(self._transcript_text)


class FakeSherpaOfflineRecognizer:
    """Deterministic fake for sherpa_onnx.OfflineRecognizer."""

    def __init__(
        self,
        init_kwargs: dict[str, Any],
        *,
        transcript_text: str = "xin chào việt nam",
        fail_on_create_stream: bool = False,
        fail_on_accept: bool = False,
        fail_on_decode: bool = False,
    ) -> None:
        self.init_kwargs = dict(init_kwargs)
        self.transcript_text = transcript_text
        self.fail_on_create_stream = fail_on_create_stream
        self.fail_on_accept = fail_on_accept
        self.fail_on_decode = fail_on_decode
        self.created_streams: list[FakeSherpaStream] = []

    def create_stream(self) -> FakeSherpaStream:
        if self.fail_on_create_stream:
            raise RuntimeError("Simulated create_stream failure")
        stream = FakeSherpaStream(
            self.transcript_text,
            fail_on_accept=self.fail_on_accept,
        )
        self.created_streams.append(stream)
        return stream

    def decode_stream(self, stream: FakeSherpaStream) -> None:
        if self.fail_on_decode:
            raise RuntimeError("Simulated ONNX Runtime Conv node execution failure")
        stream.mark_decoded()


# ===========================================================================
# 1. AUDIO PREPARATION & RESAMPLING TESTS (Condition C-03)
# ===========================================================================


def test_audio_prep_16khz_passes_without_resampling() -> None:
    seg = make_segment_of_exact_samples(num_samples=3200, sample_rate=16000, segment_id=10)
    original_waveform = seg.waveform.copy()

    with patch("meeting_audio.asr.audio_utils.resample_poly") as mock_resample:
        prepared = prepare_audio_for_asr(seg)
        mock_resample.assert_not_called()

    assert isinstance(prepared, PreparedASRAudio)
    assert prepared.segment_id == 10
    assert prepared.was_resampled is False
    assert prepared.source_sample_rate == 16000
    assert prepared.model_sample_rate == MODEL_TARGET_SAMPLE_RATE
    assert prepared.source_num_samples == 3200
    assert prepared.model_num_samples == 3200
    assert prepared.duration_s == pytest.approx(0.200)
    assert prepared.crop_start_time_s == pytest.approx(seg.crop_start_time_s)
    assert prepared.crop_end_time_s == pytest.approx(seg.crop_end_time_s)
    assert prepared.waveform_16k.dtype == np.float32
    assert prepared.waveform_16k.ndim == 1
    assert prepared.waveform_16k.flags["C_CONTIGUOUS"] is True
    assert prepared.waveform_16k.flags["WRITEABLE"] is False
    assert np.array_equal(prepared.waveform_16k, original_waveform)
    assert np.array_equal(seg.waveform, original_waveform)


def test_audio_prep_8khz_resamples_to_16khz_with_resample_poly() -> None:
    seg = make_segment_of_exact_samples(num_samples=1600, sample_rate=8000, segment_id=20)
    original_waveform = seg.waveform.copy()
    original_crop_start = seg.crop_start_time_s
    original_crop_end = seg.crop_end_time_s

    prepared = prepare_audio_for_asr(seg)

    expected_16k = np.ascontiguousarray(
        resample_poly(original_waveform, up=2, down=1), dtype=np.float32
    )

    assert prepared.was_resampled is True
    assert prepared.source_sample_rate == 8000
    assert prepared.model_sample_rate == 16000
    assert prepared.source_num_samples == 1600
    assert prepared.model_num_samples == 3200
    assert prepared.duration_s == pytest.approx(0.200)
    assert prepared.crop_start_time_s == pytest.approx(original_crop_start)
    assert prepared.crop_end_time_s == pytest.approx(original_crop_end)
    assert prepared.waveform_16k.dtype == np.float32
    assert prepared.waveform_16k.ndim == 1
    assert prepared.waveform_16k.flags["C_CONTIGUOUS"] is True
    assert prepared.waveform_16k.flags["WRITEABLE"] is False
    assert np.allclose(prepared.waveform_16k, expected_16k, atol=1e-7)

    # Verify input SpeechSegmentAudio was not mutated
    assert seg.sample_rate == 8000
    assert np.array_equal(seg.waveform, original_waveform)
    assert seg.crop_start_time_s == original_crop_start
    assert seg.crop_end_time_s == original_crop_end


def test_audio_prep_prevents_double_resampling() -> None:
    seg_8k = make_segment_of_exact_samples(num_samples=1600, sample_rate=8000)
    prepared = prepare_audio_for_asr(seg_8k)

    with pytest.raises(TypeError, match="double resampling"):
        prepare_audio_for_asr(prepared)  # type: ignore[arg-type]

    with pytest.raises(TypeError, match="double resampling"):
        resample_waveform_to_16k(prepared, 16000)  # type: ignore[arg-type]


def test_audio_prep_rejects_invalid_sample_rate_nan_inf_and_mismatch() -> None:
    raw = np.zeros(1600, dtype=np.float32)

    # Invalid sample rates
    for bad_sr in (44100, 22050, 0, -16000):
        with pytest.raises(ValueError, match="Unsupported sample_rate"):
            resample_waveform_to_16k(raw, bad_sr)

    for bad_sr_type in (16000.0, "16000", True, None):
        with pytest.raises(TypeError, match="sample_rate must be an integer"):
            resample_waveform_to_16k(raw, bad_sr_type)  # type: ignore[arg-type]

    # Dimensionality & dtype checks
    with pytest.raises(ValueError, match="1-D mono array"):
        resample_waveform_to_16k(np.zeros((2, 800), dtype=np.float32), 16000)

    with pytest.raises(TypeError, match="floating-point dtype"):
        resample_waveform_to_16k(np.zeros(1600, dtype=np.int16), 16000)

    # NaN and Inf checks (including post-creation in-place mutation of SpeechSegmentAudio)
    seg_nan = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000)
    seg_nan.waveform[10] = np.nan
    with pytest.raises(ValueError, match="NaN or Inf"):
        prepare_audio_for_asr(seg_nan)

    seg_inf = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000)
    seg_inf.waveform[5] = np.inf
    with pytest.raises(ValueError, match="NaN or Inf"):
        prepare_audio_for_asr(seg_inf)

    # Out-of-bounds amplitude check
    seg_clip = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000)
    seg_clip.waveform[0] = 1.5
    with pytest.raises(ValueError, match="normalized to \\[-1.0, 1.0\\]"):
        prepare_audio_for_asr(seg_clip)

    # Duration / sample-count mismatch check
    seg_mismatch = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000)
    object.__setattr__(seg_mismatch, "crop_end_sample", seg_mismatch.crop_start_sample + 2000)
    with pytest.raises(ValueError, match="Duration/sample-count mismatch"):
        validate_segment_audio(seg_mismatch)

    seg_time_mismatch = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000)
    object.__setattr__(seg_time_mismatch, "crop_end_time_s", seg_time_mismatch.crop_start_time_s + 0.500)
    with pytest.raises(ValueError, match="crop_end_time_s"):
        validate_segment_audio(seg_time_mismatch)


# ===========================================================================
# 2. SHORT-INPUT GUARD TESTS (Condition C-02)
# ===========================================================================


def test_short_input_guard_thresholds_at_16khz_and_8khz(tmp_path: Path) -> None:
    assert compute_min_samples(16000, DEFAULT_OFFLINE_MIN_DURATION_S) == 1600
    assert compute_min_samples(8000, DEFAULT_OFFLINE_MIN_DURATION_S) == 800

    model_dir = create_dummy_model_dir(tmp_path)
    created_recognizers: list[FakeSherpaOfflineRecognizer] = []

    def factory(**kwargs: Any) -> FakeSherpaOfflineRecognizer:
        rec = FakeSherpaOfflineRecognizer(kwargs, transcript_text="đã nhận diện")
        created_recognizers.append(rec)
        return rec

    backend = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=factory,
    )
    rec = created_recognizers[0]

    # Case 1: 99 ms at 16 kHz (1,584 samples < 1,600) -> skipped without invoking recognizer
    seg_99ms_16k = make_segment_of_exact_samples(num_samples=1584, sample_rate=16000, segment_id=101)
    assert is_short_segment_audio(seg_99ms_16k) is True
    res_99_16k = backend.transcribe(ASRRequest(segment_audio=seg_99ms_16k, language="vi"))
    assert res_99_16k == ASRResult(
        segment_id=101,
        text="",
        words=None,
        language="vi",
        backend_name="S02_OFF_INT8_T4",
    )
    assert backend.short_input_skip_count == 1
    assert backend.inference_call_count == 0
    assert len(rec.created_streams) == 0

    # Case 2: 100 ms at 16 kHz (1,600 samples == 1,600) -> passes guard, invokes recognizer without zero-padding
    seg_100ms_16k = make_segment_of_exact_samples(num_samples=1600, sample_rate=16000, segment_id=102)
    assert is_short_segment_audio(seg_100ms_16k) is False
    res_100_16k = backend.transcribe(ASRRequest(segment_audio=seg_100ms_16k, language="vi"))
    assert res_100_16k.segment_id == 102
    assert res_100_16k.text == "đã nhận diện"
    assert res_100_16k.words is None
    assert backend.short_input_skip_count == 1
    assert backend.inference_call_count == 1
    assert len(rec.created_streams) == 1
    assert rec.created_streams[0].accepted_waveform is not None
    assert rec.created_streams[0].accepted_waveform.shape == (1600,)

    # Case 3: 99 ms at 8 kHz (792 samples < 800) -> skipped BEFORE resampling and without invoking recognizer
    seg_99ms_8k = make_segment_of_exact_samples(num_samples=792, sample_rate=8000, segment_id=103)
    assert is_short_segment_audio(seg_99ms_8k) is True
    with patch("meeting_audio.asr.backends.sherpa_offline.prepare_audio_for_asr") as mock_prep:
        res_99_8k = backend.transcribe(ASRRequest(segment_audio=seg_99ms_8k, language="vi"))
        mock_prep.assert_not_called()
    assert res_99_8k == ASRResult(
        segment_id=103,
        text="",
        words=None,
        language="vi",
        backend_name="S02_OFF_INT8_T4",
    )
    assert backend.short_input_skip_count == 2
    assert backend.inference_call_count == 1
    assert len(rec.created_streams) == 1

    # Case 4: 100 ms at 8 kHz (800 samples == 800) -> passes guard, resamples to 1,600 samples at 16 kHz, invokes recognizer
    seg_100ms_8k = make_segment_of_exact_samples(num_samples=800, sample_rate=8000, segment_id=104)
    assert is_short_segment_audio(seg_100ms_8k) is False
    res_100_8k = backend.transcribe(ASRRequest(segment_audio=seg_100ms_8k, language="vi"))
    assert res_100_8k.segment_id == 104
    assert res_100_8k.text == "đã nhận diện"
    assert res_100_8k.words is None
    assert backend.short_input_skip_count == 2
    assert backend.inference_call_count == 2
    assert len(rec.created_streams) == 2
    assert rec.created_streams[1].accepted_sample_rate == 16000
    assert rec.created_streams[1].accepted_waveform is not None
    assert rec.created_streams[1].accepted_waveform.shape == (1600,)


# ===========================================================================
# 3. BACKEND CONTRACT, PROJECTOR & ERROR SEMANTICS TESTS (C-01, C-04)
# ===========================================================================


def test_backend_contract_and_service_projector_integration(tmp_path: Path) -> None:
    model_dir = create_dummy_model_dir(tmp_path)

    backend = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(
            kw, transcript_text="  hôm nay họp lúc chín giờ  "
        ),
    )
    assert isinstance(backend, ASRBackendProtocol)
    assert backend.backend_name == "S02_OFF_INT8_T4"

    projector = ASRResultProjector()
    service = ASRTranscriptionService(backend=backend, projector=projector)

    # Test 8 kHz segment through full ASRTranscriptionService -> ASRResultProjector pipeline
    seg_8k = make_segment_of_exact_samples(num_samples=2400, sample_rate=8000, segment_id=7)
    raw_res, proj_res = service.process_segment(seg_8k, language="vi")

    assert isinstance(raw_res, ASRResult)
    assert raw_res.segment_id == 7
    assert raw_res.text == "hôm nay họp lúc chín giờ"
    assert raw_res.words is None
    assert raw_res.has_word_timestamps is False
    assert raw_res.language == "vi"
    assert raw_res.backend_name == "S02_OFF_INT8_T4"

    assert isinstance(proj_res, ProjectedASRResult)
    assert proj_res.segment_id == 7
    assert proj_res.text == "hôm nay họp lúc chín giờ"
    assert proj_res.words is None
    assert proj_res.has_word_timestamps is False
    assert proj_res.crop_start_time_s == pytest.approx(seg_8k.crop_start_time_s)
    assert proj_res.crop_end_time_s == pytest.approx(seg_8k.crop_end_time_s)
    assert proj_res.duration_s == pytest.approx(0.300)

    # Test short segment (< 100 ms) through full ASRTranscriptionService -> ASRResultProjector
    seg_short = make_segment_of_exact_samples(num_samples=400, sample_rate=8000, segment_id=8)
    raw_short, proj_short = service.process_segment(seg_short, language="vi")
    assert raw_short.text == ""
    assert raw_short.words is None
    assert proj_short.text == ""
    assert proj_short.words is None
    assert proj_short.crop_start_time_s == pytest.approx(seg_short.crop_start_time_s)
    assert proj_short.crop_end_time_s == pytest.approx(seg_short.crop_end_time_s)


def test_valid_empty_transcript_from_model_vs_runtime_inference_failure(tmp_path: Path) -> None:
    model_dir = create_dummy_model_dir(tmp_path)
    seg = make_segment_of_exact_samples(num_samples=3200, sample_rate=16000, segment_id=15)
    req = ASRRequest(segment_audio=seg, language="vi")

    # 1. Valid empty transcript from model ("   ") returns empty ASRResult with inference_call_count == 1
    backend_empty = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw, transcript_text="   "),
    )
    res_empty = backend_empty.transcribe(req)
    assert res_empty.text == ""
    assert res_empty.words is None
    assert backend_empty.inference_call_count == 1
    assert backend_empty.short_input_skip_count == 0

    # 2. Runtime decode_stream exception MUST raise ASRBackendInferenceError, NOT return empty ASRResult
    backend_fail_decode = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw, fail_on_decode=True),
    )
    with pytest.raises(ASRBackendInferenceError, match="sherpa-onnx inference failed"):
        backend_fail_decode.transcribe(req)

    # 3. Runtime create_stream exception MUST raise ASRBackendInferenceError
    backend_fail_stream = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw, fail_on_create_stream=True),
    )
    with pytest.raises(ASRBackendInferenceError, match="sherpa-onnx inference failed"):
        backend_fail_stream.transcribe(req)


def test_initialization_failures_distinguishable_from_no_speech(tmp_path: Path) -> None:
    # Missing directory / missing encoder file
    empty_dir = tmp_path / "missing_dir"
    empty_dir.mkdir()
    with pytest.raises(ASRBackendInitializationError, match="Missing encoder ONNX file"):
        SherpaZipformerOfflineBackend(
            SherpaOfflineConfig(model_dir=empty_dir),
            recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
        )

    # JSON tokens file instead of plain-text token-to-ID mapping
    bad_tokens_dir = create_dummy_model_dir(tmp_path, variant="S02_OFF_INT8_T4")
    (bad_tokens_dir / "config.json").write_text('{"model_type": "zipformer"}', encoding="utf-8")
    with pytest.raises(ASRBackendInitializationError, match="appears to be JSON"):
        SherpaZipformerOfflineBackend(
            SherpaOfflineConfig(model_dir=bad_tokens_dir),
            recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
        )

    # Recognizer factory runtime exception during load
    valid_dir = create_dummy_model_dir(tmp_path / "valid")

    def failing_factory(**kwargs: Any) -> Any:
        raise RuntimeError("ONNX graph corrupted")

    with pytest.raises(ASRBackendInitializationError, match="Failed to initialize sherpa-onnx"):
        SherpaZipformerOfflineBackend(
            SherpaOfflineConfig(model_dir=valid_dir),
            recognizer_factory=failing_factory,
        )


def test_invalid_request_options_and_unsupported_repetition_penalty_rejected(tmp_path: Path) -> None:
    model_dir = create_dummy_model_dir(tmp_path)
    backend = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
    )
    seg = make_segment_of_exact_samples(num_samples=3200, sample_rate=16000)

    with pytest.raises(TypeError, match="ASRRequest"):
        backend.transcribe("not_a_request")  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="only task='transcribe' is supported"):
        backend.transcribe(ASRRequest(segment_audio=seg, task="translate"))

    with pytest.raises(ValueError, match="only Vietnamese"):
        backend.transcribe(ASRRequest(segment_audio=seg, language="en"))

    with pytest.raises(ValueError, match="repetition_penalty"):
        backend.transcribe(
            ASRRequest(segment_audio=seg, decoding_options={"repetition_penalty": 1.2})
        )


# ===========================================================================
# 4. CONFIGURATION, BLANK PENALTY, THREADING & LIFECYCLE TESTS (C-05, C-07, C-08)
# ===========================================================================


def test_blank_penalty_and_num_threads_reach_sherpa_config(tmp_path: Path) -> None:
    model_dir = create_dummy_model_dir(tmp_path)

    # Default config: blank_penalty=0.0, num_threads=2
    backend_default = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
    )
    assert backend_default.config.blank_penalty == 0.0
    assert backend_default.config.num_threads == 2
    assert backend_default.recognizer_init_kwargs["blank_penalty"] == 0.0
    assert backend_default.recognizer_init_kwargs["num_threads"] == 2
    assert backend_default.recognizer_init_kwargs["sample_rate"] == 16000
    assert backend_default.recognizer_init_kwargs["feature_dim"] == 80
    assert backend_default.recognizer_init_kwargs["decoding_method"] == "greedy_search"

    # Configurable blank_penalty=0.25 and num_threads=1
    backend_custom = SherpaZipformerOfflineBackend(
        model_dir=model_dir,
        blank_penalty=0.25,
        num_threads=1,
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
    )
    assert backend_custom.config.blank_penalty == pytest.approx(0.25)
    assert backend_custom.config.num_threads == 1
    assert backend_custom.recognizer_init_kwargs["blank_penalty"] == pytest.approx(0.25)
    assert backend_custom.recognizer_init_kwargs["num_threads"] == 1

    # Invalid num_threads or blank_penalty rejected
    with pytest.raises(ValueError, match="num_threads"):
        SherpaOfflineConfig(num_threads=0)
    with pytest.raises(ValueError, match="num_threads"):
        SherpaOfflineConfig(num_threads=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="blank_penalty"):
        SherpaOfflineConfig(blank_penalty=float("nan"))


def test_lifecycle_close_and_context_manager(tmp_path: Path) -> None:
    model_dir = create_dummy_model_dir(tmp_path)
    seg = make_segment_of_exact_samples(num_samples=3200, sample_rate=16000)
    req = ASRRequest(segment_audio=seg, language="vi")

    with SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_dir=model_dir),
        recognizer_factory=lambda **kw: FakeSherpaOfflineRecognizer(kw),
    ) as backend:
        assert backend.is_closed is False
        assert backend.license_info.spdx_id == "CC-BY-NC-ND-4.0"
        assert backend.license_info.commercial_use_allowed is False
        assert backend.is_short_guard_empirically_probed is True
        res = backend.transcribe(req)
        assert res.text == "xin chào việt nam"

    assert backend.is_closed is True
    with pytest.raises(ASRBackendClosedError, match="closed backend"):
        backend.transcribe(req)


def test_repository_model_paths_and_probed_variant_metadata() -> None:
    assert EMPIRICALLY_PROBED_SHORT_INPUT_MODELS == ("S02_OFF_INT8_T4", "S01_OFF_INT8")

    project_root()
    s02_dir = models_root() / "S02_Zipformer_150M"
    if s02_dir.exists():
        paths = resolve_sherpa_offline_model_paths(SherpaOfflineConfig(model_variant="S02_OFF_INT8_T4"))
        assert paths.encoder_path.name == "encoder-epoch-11-avg-2.int8.onnx"
        assert paths.decoder_path.name == "decoder-epoch-11-avg-2.int8.onnx"
        assert paths.joiner_path.name == "joiner-epoch-11-avg-2.int8.onnx"
        assert paths.tokens_path.name == "config.json"


# ===========================================================================
# 5. REAL-MODEL SMOKE TEST (Executed when sherpa_onnx & S02 INT8 exist on disk)
# ===========================================================================


def _has_sherpa_and_s02_artifacts() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    repo_root = project_root()
    s02_encoder = (
        repo_root
        / "ASR_Benchmark"
        / "Models"
        / "S02_Zipformer_150M"
        / "encoder-epoch-11-avg-2.int8.onnx"
    )
    return s02_encoder.is_file()


@pytest.mark.skipif(
    not _has_sherpa_and_s02_artifacts(),
    reason="sherpa_onnx or S02_Zipformer_150M artifacts not available in current interpreter",
)
def test_real_s02_int8_model_smoke_test() -> None:
    """Smoke test loading the real S02_OFF_INT8_T4 ONNX model and verifying guard + inference."""
    for bp in (0.0, 0.25):
        with SherpaZipformerOfflineBackend(
            SherpaOfflineConfig(
                model_variant="S02_OFF_INT8_T4",
                blank_penalty=bp,
                num_threads=2,
            )
        ) as backend:
            service = ASRTranscriptionService(backend=backend)

            # 1. Sub-100ms inputs (50 ms and 99 ms at 8 kHz and 16 kHz) skip sherpa-onnx safely
            seg_50ms_16k = make_segment_of_exact_samples(num_samples=800, sample_rate=16000, segment_id=1)
            raw_50, proj_50 = service.process_segment(seg_50ms_16k, language="vi")
            assert raw_50.text == ""
            assert raw_50.words is None
            assert proj_50.words is None
            assert backend.short_input_skip_count == 1
            assert backend.inference_call_count == 0

            seg_99ms_8k = make_segment_of_exact_samples(num_samples=792, sample_rate=8000, segment_id=2)
            raw_99_8k, _ = service.process_segment(seg_99ms_8k, language="vi")
            assert raw_99_8k.text == ""
            assert backend.short_input_skip_count == 2
            assert backend.inference_call_count == 0

            # 2. >= 100ms inputs (100 ms at 8 kHz and 250 ms at 16 kHz) execute real ONNX inference without error
            seg_100ms_8k = make_segment_of_exact_samples(num_samples=800, sample_rate=8000, segment_id=3)
            raw_100_8k, proj_100_8k = service.process_segment(seg_100ms_8k, language="vi")
            assert isinstance(raw_100_8k.text, str)
            assert raw_100_8k.words is None
            assert proj_100_8k.duration_s == pytest.approx(0.100)
            assert backend.inference_call_count == 1

            seg_250ms_16k = make_segment_of_exact_samples(num_samples=4000, sample_rate=16000, segment_id=4)
            raw_250_16k, proj_250_16k = service.process_segment(seg_250ms_16k, language="vi")
            assert isinstance(raw_250_16k.text, str)
            assert raw_250_16k.words is None
            assert proj_250_16k.duration_s == pytest.approx(0.250)
            assert backend.inference_call_count == 2
