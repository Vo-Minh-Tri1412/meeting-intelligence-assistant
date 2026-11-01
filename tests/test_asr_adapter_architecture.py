"""Unit tests for Phase 7A ASR Contract and Adapter Architecture."""

from __future__ import annotations

import math
import numpy as np
import pytest

from ASR import (
    ASRBackendProtocol,
    ASRRequest,
    ASRResult,
    ASRResultProjector,
    ASRTranscriptionService,
    FakeASRBackend,
    ProjectedASRResult,
    ProjectedWordResult,
    WordResult,
    make_speech_segment_audio,
)
from VAD.pipeline.contracts import VADSegment


def make_test_audio_segment(
    sample_rate: int = 16000,
    segment_id: int = 1,
    speech_start_s: float = 1.0,
    speech_end_s: float = 2.0,
    total_audio_s: float = 4.0,
    pre_roll_ms: float = 80.0,
    post_roll_ms: float = 80.0,
) -> tuple[np.ndarray, object]:
    """Helper to create test audio and SpeechSegmentAudio."""
    n_samples = int(round(total_audio_s * sample_rate))
    t = np.arange(n_samples) / sample_rate
    waveform = (0.2 * np.sin(2 * np.pi * 200.0 * t)).astype(np.float32)

    vad_seg = VADSegment(speech_start_s, speech_end_s)
    seg_audio = make_speech_segment_audio(
        waveform,
        sample_rate,
        vad_seg,
        segment_id=segment_id,
        pre_roll_ms=pre_roll_ms,
        post_roll_ms=post_roll_ms,
    )
    return waveform, seg_audio


def test_1_create_asr_request_from_valid_segment_audio() -> None:
    _, seg = make_test_audio_segment()
    req = ASRRequest(
        segment_audio=seg,
        language="vi",
        task="transcribe",
        decoding_options={"temperature": 0.0},
    )

    assert req.segment_audio is seg  # No unnecessary waveform copy
    assert req.language == "vi"
    assert req.task == "transcribe"
    assert req.decoding_options == {"temperature": 0.0}

    # Invalid requests
    with pytest.raises(TypeError, match="segment_audio"):
        ASRRequest(segment_audio=None)

    with pytest.raises(ValueError, match="task"):
        ASRRequest(segment_audio=seg, task="")

    with pytest.raises(ValueError, match="language"):
        ASRRequest(segment_audio=seg, language="")

    with pytest.raises(TypeError, match="decoding_options"):
        ASRRequest(segment_audio=seg, decoding_options="invalid")


def test_2_fake_backend_receives_correct_segment_metadata_and_sample_rate() -> None:
    backend = FakeASRBackend()
    assert isinstance(backend, ASRBackendProtocol)
    assert backend.backend_name == "fake_backend"

    _, seg = make_test_audio_segment(sample_rate=16000, segment_id=42)
    req = ASRRequest(segment_audio=seg, language="vi")

    result = backend.transcribe(req)
    assert len(backend.recorded_requests) == 1
    recorded = backend.recorded_requests[0]
    assert recorded.segment_audio.sample_rate == 16000
    assert recorded.segment_audio.segment_id == 42
    assert result.segment_id == 42
    assert result.language == "vi"
    assert result.backend_name == "fake_backend"


def test_3_sentence_level_transcript_without_word_timestamps_is_valid() -> None:
    _, seg = make_test_audio_segment(segment_id=3)
    raw_result = ASRResult(
        segment_id=3,
        text="Hôm nay trời đẹp",
        words=None,
        language="vi",
        backend_name="test_backend",
    )
    assert raw_result.has_word_timestamps is False

    projector = ASRResultProjector()
    projected = projector.project(raw_result, seg)

    assert isinstance(projected, ProjectedASRResult)
    assert projected.segment_id == 3
    assert projected.text == "Hôm nay trời đẹp"
    assert projected.words is None
    assert projected.has_word_timestamps is False
    assert projected.crop_start_time_s == seg.crop_start_time_s
    assert projected.crop_end_time_s == seg.crop_end_time_s


def test_4_word_level_timestamps_projected_correctly_to_absolute_timeline() -> None:
    # Speech: [2.0, 3.0], pre-roll: 80ms (0.08s) -> crop_start = 1.92s
    _, seg = make_test_audio_segment(
        sample_rate=16000,
        segment_id=5,
        speech_start_s=2.0,
        speech_end_s=3.0,
        pre_roll_ms=80.0,
        post_roll_ms=80.0,
    )
    assert seg.crop_start_time_s == pytest.approx(1.92)

    # Raw words with relative timestamps from start of crop (0.0s)
    words = (
        WordResult(text="Xin", start_s=0.08, end_s=0.38, confidence=0.98),
        WordResult(text="chào", start_s=0.40, end_s=0.80, confidence=0.95),
    )
    raw_result = ASRResult(
        segment_id=5,
        text="Xin chào",
        words=words,
        language="vi",
    )
    assert raw_result.has_word_timestamps is True

    projector = ASRResultProjector()
    projected = projector.project(raw_result, seg)

    assert projected.has_word_timestamps is True
    assert projected.words is not None
    assert len(projected.words) == 2

    # Expected: 1.92 + 0.08 = 2.00s, 1.92 + 0.38 = 2.30s
    w1 = projected.words[0]
    assert w1.text == "Xin"
    assert w1.start_s == pytest.approx(2.00)
    assert w1.end_s == pytest.approx(2.30)
    assert w1.confidence == 0.98

    # Expected: 1.92 + 0.40 = 2.32s, 1.92 + 0.80 = 2.72s
    w2 = projected.words[1]
    assert w2.text == "chào"
    assert w2.start_s == pytest.approx(2.32)
    assert w2.end_s == pytest.approx(2.72)
    assert w2.confidence == 0.95


def test_5_timestamps_use_crop_start_as_origin_not_speech_start() -> None:
    # Speech: [10.0, 12.0], pre-roll: 80ms (0.08s) -> crop_start = 9.92s
    _, seg = make_test_audio_segment(
        sample_rate=16000,
        segment_id=1,
        speech_start_s=10.0,
        speech_end_s=12.0,
        total_audio_s=15.0,
        pre_roll_ms=80.0,
    )
    assert seg.crop_start_time_s == pytest.approx(9.92)
    assert seg.speech_start_time_s == pytest.approx(10.0)

    # Word at relative 0.04s inside pre-roll
    raw_result = ASRResult(
        segment_id=1,
        text="ừm",
        words=(WordResult(text="ừm", start_s=0.04, end_s=0.07),),
    )

    projector = ASRResultProjector()
    projected = projector.project(raw_result, seg)
    assert projected.words is not None

    # Crucial check: origin is crop_start (9.92s), NOT speech_start (10.0s)
    # Correct: 9.92 + 0.04 = 9.96s
    # Incorrect (if speech_start used): 10.0 + 0.04 = 10.04s
    assert projected.words[0].start_s == pytest.approx(9.96)
    assert projected.words[0].start_s != pytest.approx(10.04)


def test_6_negative_timestamp_rejected() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        WordResult(text="lỗi", start_s=-0.05, end_s=0.2)


def test_7_timestamp_exceeding_crop_interval_rejected() -> None:
    _, seg = make_test_audio_segment(speech_start_s=1.0, speech_end_s=2.0)
    duration = seg.duration_s

    # Word exceeds crop duration
    invalid_words = (WordResult(text="lỗi", start_s=0.1, end_s=duration + 0.5),)
    raw_result = ASRResult(segment_id=seg.segment_id, text="lỗi", words=invalid_words)

    projector = ASRResultProjector()
    with pytest.raises(ValueError, match="exceeds crop duration"):
        projector.project(raw_result, seg)


def test_8_inverted_timestamp_start_greater_than_end_rejected() -> None:
    with pytest.raises(ValueError, match="must be <= end_s"):
        WordResult(text="lỗi", start_s=0.5, end_s=0.2)


def test_9_incomplete_timestamp_pair_rejected() -> None:
    with pytest.raises(ValueError, match="both be provided or both be None"):
        WordResult(text="lỗi", start_s=0.1, end_s=None)

    with pytest.raises(ValueError, match="both be provided or both be None"):
        WordResult(text="lỗi", start_s=None, end_s=0.5)

    # Valid: both None
    w_none = WordResult(text="hợp lệ", start_s=None, end_s=None)
    assert w_none.start_s is None
    assert w_none.end_s is None


def test_10_no_word_alignment_does_not_invent_alignment() -> None:
    _, seg = make_test_audio_segment(segment_id=9)
    projector = ASRResultProjector()

    # Case A: words is None -> projected words is None
    res_none = ASRResult(segment_id=9, text="Không có word timestamps", words=None)
    proj_none = projector.project(res_none, seg)
    assert proj_none.words is None

    # Case B: words provided without timestamps -> projected words retains None timestamps
    words_no_time = (
        WordResult(text="một", start_s=None, end_s=None, confidence=0.8),
        WordResult(text="hai", start_s=None, end_s=None, confidence=0.9),
    )
    res_no_time = ASRResult(segment_id=9, text="một hai", words=words_no_time)
    proj_no_time = projector.project(res_no_time, seg)
    assert proj_no_time.words is not None
    assert len(proj_no_time.words) == 2
    assert proj_no_time.words[0].start_s is None
    assert proj_no_time.words[0].end_s is None
    assert proj_no_time.words[1].start_s is None
    assert proj_no_time.words[1].end_s is None


def test_11_projection_does_not_mutate_raw_asr_result() -> None:
    _, seg = make_test_audio_segment(segment_id=11)
    word = WordResult(text="nguyên", start_s=0.1, end_s=0.3, confidence=0.9)
    raw_result = ASRResult(
        segment_id=11,
        text="nguyên",
        words=(word,),
        language="vi",
        backend_name="test",
    )

    projector = ASRResultProjector()
    projected = projector.project(raw_result, seg)

    # Check raw result was not modified
    assert raw_result.words is not None
    assert raw_result.words[0].start_s == 0.1
    assert raw_result.words[0].end_s == 0.3
    # Check projected word has different (absolute) timestamp
    assert projected.words is not None
    assert projected.words[0].start_s != raw_result.words[0].start_s
    assert projected.words[0].start_s == pytest.approx(seg.crop_start_time_s + 0.1)


def test_12_segment_id_preserved_and_mismatch_rejected() -> None:
    _, seg = make_test_audio_segment(segment_id=12)
    projector = ASRResultProjector()

    valid_res = ASRResult(segment_id=12, text="đúng id")
    proj = projector.project(valid_res, seg)
    assert proj.segment_id == 12

    mismatch_res = ASRResult(segment_id=999, text="sai id")
    with pytest.raises(ValueError, match="segment_id mismatch"):
        projector.project(mismatch_res, seg)


def test_13_supported_sample_rates_8k_and_16k() -> None:
    for sr in (8000, 16000):
        _, seg = make_test_audio_segment(sample_rate=sr, segment_id=sr)
        backend = FakeASRBackend(default_text=f"test at {sr}")
        service = ASRTranscriptionService(backend)

        raw, projected = service.process_segment(seg)
        assert raw.segment_id == sr
        assert projected.segment_id == sr
        assert projected.text == f"test at {sr}"
        assert projected.crop_start_time_s == seg.crop_start_time_s
        assert projected.crop_end_time_s == seg.crop_end_time_s


def test_14_input_audio_waveform_and_metadata_not_mutated() -> None:
    waveform, seg = make_test_audio_segment()
    original_copy = seg.waveform.copy()
    original_crop_start = seg.crop_start_time_s
    original_crop_end = seg.crop_end_time_s
    original_id = seg.segment_id

    backend = FakeASRBackend()
    service = ASRTranscriptionService(backend)
    raw, projected = service.process_segment(seg)

    # Assert immutability of input segment
    assert np.array_equal(seg.waveform, original_copy)
    assert seg.crop_start_time_s == original_crop_start
    assert seg.crop_end_time_s == original_crop_end
    assert seg.segment_id == original_id
