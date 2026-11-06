import numpy as np
import pytest

from meeting_audio import (
    AudioDataUnavailableError,
    AudioWindowNotReadyError,
    FinalizedSpeechInterval,
    SegmentAudioHandoff,
    WaveformBuffer,
)


def test_stream_chunks_are_joined_with_correct_absolute_crop_times() -> None:
    buffer = WaveformBuffer(16_000)
    source = np.linspace(-0.5, 0.5, 16_000, dtype=np.float32)
    buffer.append(source[:7_000])
    buffer.append(source[7_000:])

    segment = buffer.make_speech_segment_audio(0.5, 0.7)
    assert segment.crop_start_time_s == pytest.approx(0.42)
    assert segment.crop_end_time_s == pytest.approx(0.78)
    assert segment.waveform.size == int(0.36 * 16_000)
    np.testing.assert_array_equal(segment.waveform, source[6_720:12_480])


def test_does_not_clip_post_roll_at_temporary_stream_boundary() -> None:
    buffer = WaveformBuffer(16_000)
    buffer.append(np.zeros(8_000, dtype=np.float32))

    with pytest.raises(AudioWindowNotReadyError, match="post-roll"):
        buffer.make_speech_segment_audio(0.4, 0.5)

    buffer.append(np.zeros(8_000, dtype=np.float32))
    segment = buffer.make_speech_segment_audio(0.4, 0.5)
    assert segment.crop_end_time_s == pytest.approx(0.58)


def test_clips_post_roll_at_true_end_of_stream() -> None:
    buffer = WaveformBuffer(8_000)
    buffer.append(np.zeros(8_000, dtype=np.float32))
    buffer.finish()

    segment = buffer.make_speech_segment_audio(0.9, 1.0)
    assert segment.crop_start_time_s == pytest.approx(0.82)
    assert segment.crop_end_time_s == pytest.approx(1.0)


def test_clips_pre_roll_at_true_stream_start() -> None:
    buffer = WaveformBuffer(8_000)
    buffer.append(np.zeros(4_000, dtype=np.float32))

    segment = buffer.make_speech_segment_audio(0.02, 0.1)
    assert segment.crop_start_time_s == 0.0
    assert segment.crop_end_time_s == pytest.approx(0.18)


def test_discard_before_preserves_timeline_and_rejects_old_crop() -> None:
    buffer = WaveformBuffer(8_000)
    buffer.append(np.zeros(8_000, dtype=np.float32))
    buffer.discard_before(0.5)
    buffer.append(np.zeros(8_000, dtype=np.float32))

    assert buffer.start_time_s == pytest.approx(0.5)
    assert buffer.end_time_s == pytest.approx(2.0)
    with pytest.raises(AudioDataUnavailableError):
        buffer.make_speech_segment_audio(0.55, 0.65)

    segment = buffer.make_speech_segment_audio(0.7, 0.8, pre_roll_s=0.1)
    assert segment.crop_start_time_s == pytest.approx(0.6)


def test_no_append_after_finish_and_no_discard_beyond_received_audio() -> None:
    buffer = WaveformBuffer(16_000)
    buffer.append(np.zeros(100, dtype=np.float32))
    with pytest.raises(ValueError, match="beyond"):
        buffer.discard_before(1.0)
    buffer.finish()
    with pytest.raises(RuntimeError, match="after end-of-stream"):
        buffer.append(np.zeros(1, dtype=np.float32))


def test_handoff_runs_when_vad_finalizes_and_keeps_interval_metadata() -> None:
    buffer = WaveformBuffer(16_000)
    buffer.append(np.zeros(16_000, dtype=np.float32))
    handoff = SegmentAudioHandoff(buffer)
    audio = handoff.on_vad_finalized(FinalizedSpeechInterval(0.5, 0.8))

    assert audio.speech_interval_s == (0.5, 0.8)
    assert audio.crop_start_time_s == pytest.approx(0.42)
    assert audio.crop_end_time_s == pytest.approx(0.88)


def test_handoff_waits_for_post_roll_instead_of_returning_truncated_audio() -> None:
    buffer = WaveformBuffer(16_000)
    buffer.append(np.zeros(8_000, dtype=np.float32))
    handoff = SegmentAudioHandoff(buffer)

    with pytest.raises(AudioWindowNotReadyError):
        handoff.on_vad_finalized(FinalizedSpeechInterval(0.4, 0.5))
