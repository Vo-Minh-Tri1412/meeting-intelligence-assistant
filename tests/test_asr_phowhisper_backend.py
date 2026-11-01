"""Automated unit and smoke tests for Checkpoint 7C.4.1: PhoWhisper S06B Offline Adapter.

Covers:
    1. Lazy loading invariant (adapter instantiation does not load the model; loading occurs on first use).
    2. Backend protocol conformance (ASRBackendProtocol, backend_name, license_info).
    3. Gate parameter forwarding (condition_on_previous_text, vad_filter, without_timestamps, beam_size=1, language='vi').
    4. Decoding options handling (allowed overrides, rejection of unknown options).
    5. Transcript assembly from segments and strict words=None enforcement.
    6. Audio preparation and resampling (16 kHz direct pass-through, 8 kHz -> 16 kHz resample_poly, input immutability).
    7. No 100 ms Zipformer short-input guard (short segments like 50 ms are processed).
    8. Error handling hierarchy (ASRBackendInitializationError, ASRBackendInferenceError, ASRBackendClosedError).
    9. Lifecycle and idempotent close().
    10. ASRTranscriptionService and ASRResultProjector integration.
    11. Isolated real-model smoke test (executed when faster_whisper and S06B artifacts are available).
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from ASR import (
    ASRBackendClosedError,
    ASRBackendError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    ASRBackendProtocol,
    ASRRequest,
    ASRResult,
    ASRResultProjector,
    ASRTranscriptionService,
    MODEL_TARGET_SAMPLE_RATE,
    PhoWhisperConfig,
    PhoWhisperOfflineBackend,
    SpeechSegmentAudio,
    prepare_audio_for_asr,
    resolve_phowhisper_model_dir,
)
from VAD.pipeline.contracts import VADSegment


# ---------------------------------------------------------------------------
# Test Helpers & Fake Whisper Models
# ---------------------------------------------------------------------------


def make_segment(
    num_samples: int,
    sample_rate: int = 16000,
    *,
    segment_id: int = 1,
    freq_hz: float = 300.0,
) -> SpeechSegmentAudio:
    """Create a valid SpeechSegmentAudio with given sample count and rate."""
    t = np.arange(num_samples, dtype=np.float64) / float(sample_rate)
    waveform = (0.3 * np.sin(2.0 * np.pi * freq_hz * t)).astype(np.float32)
    start_s = 0.0
    end_s = num_samples / float(sample_rate)
    vad_seg = VADSegment(start_time_s=start_s, end_time_s=end_s)
    return SpeechSegmentAudio(
        segment_id=segment_id,
        segment=vad_seg,
        crop_start_sample=0,
        crop_end_sample=num_samples,
        crop_start_time_s=start_s,
        crop_end_time_s=end_s,
        sample_rate=sample_rate,
        waveform=waveform,
    )


class FakeWhisperSegment:
    """Mock Segment returned by faster_whisper."""

    def __init__(self, text: str, start: float = 0.0, end: float = 1.0) -> None:
        self.text = text
        self.start = start
        self.end = end


class FakeWhisperModel:
    """Deterministic fake for faster_whisper.WhisperModel."""

    def __init__(
        self,
        return_texts: list[str] | None = None,
        *,
        fail_on_transcribe: bool = False,
    ) -> None:
        self.return_texts = return_texts if return_texts is not None else ["xin chào", "việt nam"]
        self.fail_on_transcribe = fail_on_transcribe
        self.transcribe_calls: list[dict[str, Any]] = []

    def transcribe(
        self,
        audio: np.ndarray,
        **kwargs: Any,
    ) -> tuple[list[FakeWhisperSegment], Any]:
        if self.fail_on_transcribe:
            raise RuntimeError("Simulated CTranslate2 transcribe failure")

        call_record = {
            "audio_len": len(audio),
            "audio_dtype": audio.dtype,
            "kwargs": kwargs,
        }
        self.transcribe_calls.append(call_record)

        segments = [
            FakeWhisperSegment(txt, start=i * 0.5, end=(i + 1) * 0.5)
            for i, txt in enumerate(self.return_texts)
        ]
        info = MagicMock(language=kwargs.get("language", "vi"), duration=len(audio) / 16000.0)
        return segments, info


# ---------------------------------------------------------------------------
# 1. LAZY LOADING INVARIANT TESTS
# ---------------------------------------------------------------------------


def test_lazy_loading_does_not_load_model_at_init() -> None:
    loader_mock = MagicMock(return_value=FakeWhisperModel())
    backend = PhoWhisperOfflineBackend(model_loader=loader_mock)

    assert not backend.is_loaded
    loader_mock.assert_not_called()


def test_lazy_loading_loads_model_on_ensure_loaded() -> None:
    loader_mock = MagicMock(return_value=FakeWhisperModel())
    backend = PhoWhisperOfflineBackend(model_loader=loader_mock)

    backend.ensure_loaded()
    assert backend.is_loaded
    loader_mock.assert_called_once()

    # Calling ensure_loaded a second time does not re-initialize
    backend.ensure_loaded()
    loader_mock.assert_called_once()


def test_lazy_loading_loads_model_on_first_transcribe() -> None:
    fake_model = FakeWhisperModel(["hôm nay thời tiết đẹp"])
    loader_mock = MagicMock(return_value=fake_model)
    backend = PhoWhisperOfflineBackend(model_loader=loader_mock)

    assert not backend.is_loaded

    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg)
    res = backend.transcribe(req)

    assert backend.is_loaded
    loader_mock.assert_called_once()
    assert res.text == "hôm nay thời tiết đẹp"

    # Second transcribe reuses the same loaded model
    backend.transcribe(req)
    loader_mock.assert_called_once()
    assert backend.inference_call_count == 2


# ---------------------------------------------------------------------------
# 2. BACKEND PROTOCOL & METADATA TESTS
# ---------------------------------------------------------------------------


def test_conforms_to_asr_backend_protocol() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)
    assert isinstance(backend, ASRBackendProtocol)
    assert backend.backend_name == "PhoWhisper_S06B_SMALL_INT8"


def test_backend_custom_name() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(
        backend_name="CustomPhoWhisper",
        model_loader=lambda cfg: fake_model,
    )
    assert backend.backend_name == "CustomPhoWhisper"


def test_license_info() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)
    lic = backend.license_info
    assert lic.model_family == "vinai/PhoWhisper-small"
    assert lic.spdx_id == "MIT"
    assert lic.commercial_use_allowed is True


# ---------------------------------------------------------------------------
# 3. GATE PARAMETER FORWARDING & DECODING OPTIONS
# ---------------------------------------------------------------------------


def test_gate_default_inference_kwargs() -> None:
    fake_model = FakeWhisperModel(["kết quả"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg)
    backend.transcribe(req)

    assert len(fake_model.transcribe_calls) == 1
    call_kwargs = fake_model.transcribe_calls[0]["kwargs"]
    assert call_kwargs["language"] == "vi"
    assert call_kwargs["beam_size"] == 1
    assert call_kwargs["without_timestamps"] is True
    assert call_kwargs["vad_filter"] is False
    assert call_kwargs["condition_on_previous_text"] is False


def test_decoding_options_allowed_overrides() -> None:
    fake_model = FakeWhisperModel(["kết quả"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(
        segment_audio=seg,
        decoding_options={
            "beam_size": 2,
            "vad_filter": True,
            "condition_on_previous_text": True,
        },
    )
    backend.transcribe(req)

    call_kwargs = fake_model.transcribe_calls[0]["kwargs"]
    assert call_kwargs["beam_size"] == 2
    assert call_kwargs["vad_filter"] is True
    assert call_kwargs["condition_on_previous_text"] is True


def test_decoding_options_rejects_unknown_keys() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(
        segment_audio=seg,
        decoding_options={"repetition_penalty": 1.2},
    )
    with pytest.raises(ValueError, match="Unsupported per-request decoding_options"):
        backend.transcribe(req)


def test_rejects_non_vietnamese_language() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg, language="en")
    with pytest.raises(ValueError, match="only Vietnamese"):
        backend.transcribe(req)


def test_rejects_non_transcribe_task() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg, task="translate")
    with pytest.raises(ValueError, match="only task='transcribe' is supported"):
        backend.transcribe(req)


# ---------------------------------------------------------------------------
# 4. TRANSCRIPT ASSEMBLY & STRICT WORDS=NONE
# ---------------------------------------------------------------------------


def test_transcript_assembled_and_words_none() -> None:
    fake_model = FakeWhisperModel(["  xin chào  ", " quý khách  ", "  "])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000, segment_id=42)
    req = ASRRequest(segment_audio=seg)
    res = backend.transcribe(req)

    assert isinstance(res, ASRResult)
    assert res.segment_id == 42
    assert res.text == "xin chào quý khách"
    assert res.words is None  # Strict PhoWhisper Condition: words=None
    assert res.language == "vi"
    assert res.backend_name == "PhoWhisper_S06B_SMALL_INT8"


# ---------------------------------------------------------------------------
# 5. AUDIO PREPARATION & SAMPLE RATE SUPPORT
# ---------------------------------------------------------------------------


def test_16khz_direct_pass_through() -> None:
    fake_model = FakeWhisperModel(["băng thông rộng"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(8000, 16000)  # 0.5s at 16k
    orig_copy = seg.waveform.copy()

    req = ASRRequest(segment_audio=seg)
    backend.transcribe(req)

    # Audio length received by model is exactly 8000
    assert fake_model.transcribe_calls[0]["audio_len"] == 8000
    # Original waveform was not modified
    np.testing.assert_array_equal(seg.waveform, orig_copy)


def test_8khz_resampled_to_16khz() -> None:
    fake_model = FakeWhisperModel(["âm thanh điện thoại"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(4000, 8000)  # 0.5s at 8k
    orig_copy = seg.waveform.copy()

    req = ASRRequest(segment_audio=seg)
    backend.transcribe(req)

    # 4000 samples at 8k resampled by 2x to 8000 samples at 16k
    assert fake_model.transcribe_calls[0]["audio_len"] == 8000
    # Original waveform was not modified
    np.testing.assert_array_equal(seg.waveform, orig_copy)


# ---------------------------------------------------------------------------
# 6. NO 100 MS SHORT-INPUT GUARD FOR S06B
# ---------------------------------------------------------------------------


def test_short_50ms_segment_processed_without_guard_skipping() -> None:
    """PhoWhisper does not have the 100 ms Zipformer guard and processes 50 ms audio."""
    fake_model = FakeWhisperModel(["ngắn"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    # 50 ms at 16 kHz = 800 samples (< 100 ms)
    seg = make_segment(800, 16000)
    req = ASRRequest(segment_audio=seg)
    res = backend.transcribe(req)

    assert len(fake_model.transcribe_calls) == 1
    assert fake_model.transcribe_calls[0]["audio_len"] == 800
    assert res.text == "ngắn"


# ---------------------------------------------------------------------------
# 7. TYPED EXCEPTION HIERARCHY
# ---------------------------------------------------------------------------


def test_closed_backend_raises_asr_backend_closed_error() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)
    backend.close()

    assert backend.is_closed
    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg)

    with pytest.raises(ASRBackendClosedError):
        backend.transcribe(req)

    with pytest.raises(ASRBackendClosedError):
        backend.ensure_loaded()


def test_inference_failure_raises_asr_backend_inference_error() -> None:
    fake_model = FakeWhisperModel(fail_on_transcribe=True)
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    seg = make_segment(16000, 16000)
    req = ASRRequest(segment_audio=seg)

    with pytest.raises(ASRBackendInferenceError) as exc_info:
        backend.transcribe(req)

    assert issubclass(ASRBackendInferenceError, ASRBackendError)
    assert "PhoWhisper inference failed" in str(exc_info.value)


def test_initialization_failure_raises_asr_backend_initialization_error() -> None:
    def failing_loader(cfg: Any) -> Any:
        raise RuntimeError("Disk read error while loading model")

    backend = PhoWhisperOfflineBackend(model_loader=failing_loader)

    with pytest.raises(ASRBackendInitializationError) as exc_info:
        backend.ensure_loaded()

    assert issubclass(ASRBackendInitializationError, ASRBackendError)
    assert "Custom model_loader failed" in str(exc_info.value)


def test_invalid_model_directory_raises_initialization_error(tmp_path: Path) -> None:
    non_existent = tmp_path / "does_not_exist"
    config = PhoWhisperConfig(model_dir=non_existent)
    backend = PhoWhisperOfflineBackend(config=config)

    with pytest.raises(ASRBackendInitializationError, match="model directory does not exist"):
        backend.ensure_loaded()


def test_missing_model_files_raises_initialization_error(tmp_path: Path) -> None:
    empty_dir = tmp_path / "empty_model"
    empty_dir.mkdir()
    config = PhoWhisperConfig(model_dir=empty_dir)
    backend = PhoWhisperOfflineBackend(config=config)

    with pytest.raises(ASRBackendInitializationError, match="weights file missing"):
        backend.ensure_loaded()


# ---------------------------------------------------------------------------
# 8. LIFECYCLE & IDEMPOTENT CLOSE
# ---------------------------------------------------------------------------


def test_idempotent_close() -> None:
    fake_model = FakeWhisperModel()
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)

    backend.ensure_loaded()
    assert backend.is_loaded

    backend.close()
    assert backend.is_closed
    assert not backend.is_loaded

    # Second close() must not raise
    backend.close()
    assert backend.is_closed


# ---------------------------------------------------------------------------
# 9. ASRTRANSCRIPTIONSERVICE & TIMELINE PROJECTION INTEGRATION
# ---------------------------------------------------------------------------


def test_transcription_service_integration() -> None:
    fake_model = FakeWhisperModel(["thử nghiệm dịch vụ"])
    backend = PhoWhisperOfflineBackend(model_loader=lambda cfg: fake_model)
    service = ASRTranscriptionService(backend=backend)

    seg = make_segment(32000, 16000, segment_id=7)  # 2.0s
    raw_res, proj_res = service.process_segment(seg)

    assert raw_res.segment_id == 7
    assert raw_res.text == "thử nghiệm dịch vụ"
    assert raw_res.words is None

    assert proj_res.segment_id == 7
    assert proj_res.text == "thử nghiệm dịch vụ"
    assert proj_res.words is None
    assert proj_res.crop_start_time_s == 0.0
    assert proj_res.crop_end_time_s == 2.0


# ---------------------------------------------------------------------------
# 10. REAL MODEL SMOKE TEST (OPTIONAL/CONDITIONAL)
# ---------------------------------------------------------------------------


_REAL_S06B_DIR = Path(__file__).resolve().parents[1] / "ASR_Benchmark" / "Models" / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"
_HAS_FASTER_WHISPER = importlib.util.find_spec("faster_whisper") is not None
_HAS_REAL_S06B = _REAL_S06B_DIR.exists() and (_REAL_S06B_DIR / "model.bin").is_file()


@pytest.mark.skipif(
    not (_HAS_FASTER_WHISPER and _HAS_REAL_S06B),
    reason="Requires faster_whisper package and real S06B ct2_int8 model artifact",
)
def test_real_phowhisper_s06b_smoke() -> None:
    """Isolated smoke test running inference on the real S06B INT8 artifact."""
    config = PhoWhisperConfig(
        model_dir=_REAL_S06B_DIR,
        device="cpu",
        compute_type="int8",
        num_threads=2,
    )
    backend = PhoWhisperOfflineBackend(config=config)

    assert not backend.is_loaded

    seg = make_segment(16000, 16000, segment_id=101)  # 1.0s synthetic audio
    req = ASRRequest(segment_audio=seg)
    res = backend.transcribe(req)

    assert backend.is_loaded
    assert isinstance(res.text, str)
    assert res.words is None
    assert res.segment_id == 101
    assert backend.inference_call_count == 1

    backend.close()
    assert backend.is_closed
