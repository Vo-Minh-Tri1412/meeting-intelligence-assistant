import numpy as np
import pytest

from meeting_audio import SpeechSegmentAudio, make_speech_segment_audio


def test_default_pre_post_roll_and_preserved_vad_interval() -> None:
    waveform = np.zeros(16_000, dtype=np.float32)
    segment = make_speech_segment_audio(waveform, 16_000, 0.5, 0.8)

    assert segment.speech_interval_s == (0.5, 0.8)
    assert segment.crop_start_time_s == pytest.approx(0.42)
    assert segment.crop_end_time_s == pytest.approx(0.88)
    assert segment.waveform.shape == (int(0.46 * 16_000),)
    assert segment.waveform.dtype == np.float32
    assert segment.waveform.flags.c_contiguous


def test_crop_clips_padding_only_at_real_waveform_edges() -> None:
    waveform = np.zeros(8_000, dtype=np.float32)
    start_crop = make_speech_segment_audio(waveform, 8_000, 0.02, 0.1)
    end_crop = make_speech_segment_audio(waveform, 8_000, 0.9, 1.0)

    assert start_crop.crop_start_time_s == 0.0
    assert start_crop.crop_end_time_s == pytest.approx(0.18)
    assert end_crop.crop_start_time_s == pytest.approx(0.82)
    assert end_crop.crop_end_time_s == pytest.approx(1.0)


def test_timestamp_projection_uses_crop_start_not_speech_start() -> None:
    waveform = np.zeros(16_000, dtype=np.float32)
    segment = make_speech_segment_audio(waveform, 16_000, 0.5, 0.8)

    assert segment.project_timestamp(0.1) == pytest.approx(0.52)
    assert segment.project_timestamp(0.2) != pytest.approx(0.7)


@pytest.mark.parametrize("sample_rate", [4_000, 44_100, 16_000.0, True])
def test_rejects_unsupported_or_non_integer_sample_rate(sample_rate: int) -> None:
    with pytest.raises(ValueError, match="sample_rate"):
        make_speech_segment_audio(np.zeros(100, dtype=np.float32), sample_rate, 0.0, 0.001)


def test_rejects_invalid_waveform_shape_dtype_and_range() -> None:
    with pytest.raises(ValueError, match="1-D"):
        make_speech_segment_audio(np.zeros((2, 100), dtype=np.float32), 16_000, 0.0, 0.001)
    with pytest.raises(TypeError, match="float32"):
        make_speech_segment_audio(np.zeros(100, dtype=np.float64), 16_000, 0.0, 0.001)
    with pytest.raises(ValueError, match="NaN or Inf"):
        make_speech_segment_audio(np.array([0.0, np.nan], dtype=np.float32), 16_000, 0.0, 1 / 16_000)
    with pytest.raises(ValueError, match=r"\[-1, 1\]"):
        make_speech_segment_audio(np.array([0.0, 1.1], dtype=np.float32), 16_000, 0.0, 1 / 16_000)


def test_crop_is_owned_contiguous_and_float32_for_noncontiguous_input() -> None:
    backing = np.zeros(32_000, dtype=np.float32)
    source = backing[::2]
    segment = make_speech_segment_audio(source, 16_000, 0.2, 0.4)

    assert segment.waveform.flags.c_contiguous
    assert segment.waveform.dtype == np.float32
    segment.waveform[0] = 0.5
    assert backing[3_840] == 0.0


def test_rejects_invalid_timestamps_and_segment_beyond_waveform() -> None:
    waveform = np.zeros(16_000, dtype=np.float32)
    for start, end in ((-0.1, 0.2), (0.5, 0.5), (0.8, 0.7), (0.9, 1.1)):
        with pytest.raises(ValueError):
            make_speech_segment_audio(waveform, 16_000, start, end)


def test_speech_segment_audio_rejects_mismatched_crop_metadata() -> None:
    with pytest.raises(ValueError, match="crop timestamps"):
        SpeechSegmentAudio(
            waveform=np.zeros(100, dtype=np.float32),
            sample_rate=16_000,
            speech_start_time_s=0.0,
            speech_end_time_s=0.005,
            crop_start_time_s=0.0,
            crop_end_time_s=0.01,
        )


def test_non_sample_aligned_interval_is_covered_without_losing_edge_samples() -> None:
    waveform = np.arange(200, dtype=np.float32) / 200.0
    segment = make_speech_segment_audio(
        waveform, 8_000, 0.01009, 0.01501, pre_roll_s=0.0, post_roll_s=0.0
    )

    assert segment.crop_start_time_s <= segment.speech_start_time_s
    assert segment.crop_end_time_s >= segment.speech_end_time_s
    assert segment.waveform.size == 41
