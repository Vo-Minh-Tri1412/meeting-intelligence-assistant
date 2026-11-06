from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pytest

from meeting_audio import (
    RingBuffer,
    RingBufferVADCoordinator,
    make_speech_segment_audio,
    speech_segment_to_audio_slice,
)


@dataclass(frozen=True)
class _FakeSpeechSpan:
    start_sample: int
    end_sample: int
    epoch: int


class _FakeVADIngest:
    """Test double matching Quân's VADIngestAdapter contract."""

    def __init__(self) -> None:
        self.expected_next_sample: int | None = None
        self.epoch = 0
        self.resync_calls: list[int] = []
        self.feed_calls: list[tuple[int, int, int]] = []

    def resync(self, next_first_sample_index: int) -> None:
        if self.expected_next_sample is not None:
            self.epoch += 1
        self.expected_next_sample = next_first_sample_index
        self.resync_calls.append(next_first_sample_index)

    def feed(self, samples: np.ndarray, first_sample_index: int) -> list[_FakeSpeechSpan]:
        if self.expected_next_sample is not None and first_sample_index != self.expected_next_sample:
            raise RuntimeError(
                f"Discontinuity: expected {self.expected_next_sample}, got {first_sample_index}"
            )
        self.expected_next_sample = first_sample_index + int(samples.size)
        self.feed_calls.append((first_sample_index, int(samples.size), self.epoch))
        return [_FakeSpeechSpan(first_sample_index, first_sample_index + int(samples.size), self.epoch)]

    def flush(self) -> list[_FakeSpeechSpan]:
        return []


def test_speech_segment_to_audio_slice_maps_crop_bounds_to_milliseconds() -> None:
    waveform = np.linspace(-0.25, 0.25, 16_000, dtype=np.float32)
    segment = make_speech_segment_audio(waveform, 16_000, 0.5, 0.8)

    audio_slice = speech_segment_to_audio_slice(segment)
    assert audio_slice.start_ms == 420
    assert audio_slice.end_ms == 880
    assert audio_slice.sample_rate == 16_000
    np.testing.assert_array_equal(audio_slice.samples, segment.waveform)


def test_speech_segment_to_audio_slice_rejects_non_16khz_segment() -> None:
    waveform = np.zeros(8_000, dtype=np.float32)
    segment = make_speech_segment_audio(waveform, 8_000, 0.2, 0.5)

    with pytest.raises(ValueError, match="16000"):
        speech_segment_to_audio_slice(segment)


def test_coordinator_feeds_contiguous_chunks_and_resyncs_on_ring_buffer_overflow() -> None:
    ring = RingBuffer(capacity=100)
    vad = _FakeVADIngest()
    coordinator = RingBufferVADCoordinator(ring, vad)

    # First write: 60 samples -> no overflow
    ring.write(np.ones(60, dtype=np.float32) * 0.1)
    spans1 = coordinator.pump_available()
    assert len(spans1) == 1
    assert spans1[0] == _FakeSpeechSpan(0, 60, 0)
    assert vad.resync_calls == []

    # Second write: 120 samples -> overflows capacity=100 while 0 unread -> drops 20 samples!
    # RingBuffer.read_pointer jumps from 60 to 80.
    ring.write(np.ones(120, dtype=np.float32) * 0.2)
    spans2 = coordinator.pump_available()
    assert vad.resync_calls == [80]
    assert len(spans2) == 1
    assert spans2[0] == _FakeSpeechSpan(80, 180, 1)


def test_overflow_preserves_old_epoch_spans_before_new_epoch_output() -> None:
    class FinalizingVAD(_FakeVADIngest):
        def resync(self, next_first_sample_index: int) -> list[_FakeSpeechSpan]:
            previous_epoch = self.epoch
            previous_end = self.expected_next_sample or 0
            super().resync(next_first_sample_index)
            return [_FakeSpeechSpan(0, previous_end, previous_epoch)]

    ring = RingBuffer(capacity=100)
    vad = FinalizingVAD()
    coordinator = RingBufferVADCoordinator(ring, vad)
    ring.write(np.full(60, 0.1, dtype=np.float32))
    coordinator.pump_available()
    ring.write(np.full(120, 0.2, dtype=np.float32))

    assert coordinator.pump_available() == [
        _FakeSpeechSpan(0, 60, 0),
        _FakeSpeechSpan(80, 180, 1),
    ]
    assert coordinator.flush() == []
