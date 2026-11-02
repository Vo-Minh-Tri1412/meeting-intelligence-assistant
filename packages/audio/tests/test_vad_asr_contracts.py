import numpy as np
import pytest

from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio, make_speech_segment_audio
from meeting_audio.vad.pipeline.contracts import VADSegment


def test_crop_keeps_pre_and_post_roll_and_maps_timestamp_from_crop_start():
    waveform = np.arange(32000, dtype=np.float32) / 32000.0
    item = make_speech_segment_audio(
        waveform, 16000, VADSegment(1.0, 1.5), segment_id=3,
        pre_roll_ms=80, post_roll_ms=120,
    )

    assert isinstance(item, SpeechSegmentAudio)
    assert item.crop_start_sample == 14720
    assert item.crop_end_sample == 25920
    assert item.waveform.dtype == np.float32
    assert len(item.waveform) == 11200
    assert item.absolute_time(0.08) == pytest.approx(1.0)
    assert item.absolute_time(0.58) == pytest.approx(1.5)


def test_padding_is_clipped_at_stream_boundaries():
    waveform = np.zeros(16000, dtype=np.float32)
    item = make_speech_segment_audio(
        waveform, 16000, VADSegment(0.02, 0.2), segment_id=0,
        pre_roll_ms=80, post_roll_ms=80,
    )
    assert item.crop_start_sample == 0
    assert item.crop_end_sample == 4480
    assert item.crop_start_time_s == 0.0


def test_contract_rejects_non_normalized_or_wrong_shape_waveform():
    segment = VADSegment(0.1, 0.2)
    with pytest.raises(ValueError, match="normalized"):
        make_speech_segment_audio(np.ones(4000, dtype=np.float32) * 2, 16000, segment, 0)
    with pytest.raises(ValueError, match="1-D"):
        make_speech_segment_audio(np.zeros((2, 4000), dtype=np.float32), 16000, segment, 0)


def test_contract_rejects_invalid_segment_and_timestamp_origin():
    waveform = np.zeros(16000, dtype=np.float32)
    with pytest.raises(ValueError, match="exceeds"):
        make_speech_segment_audio(waveform, 16000, VADSegment(0.9, 1.1), 0)

    item = make_speech_segment_audio(waveform, 16000, VADSegment(0.2, 0.4), 0)
    with pytest.raises(ValueError, match="relative_time_s"):
        item.absolute_time(-0.001)
    with pytest.raises(ValueError, match="relative_time_s"):
        item.absolute_time(item.duration_s + 0.001)


def test_crop_contract_rejects_integer_audio_without_boundary_normalization():
    with pytest.raises(TypeError, match="floating-point"):
        make_speech_segment_audio(np.zeros(16000, dtype=np.int16), 16000, VADSegment(0.1, 0.2), 0)
