"""Unit tests for SlidingWindowSlicer — produces AudioSlice from RingBuffer."""

import numpy as np
import pytest

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.ring_buffer import RingBuffer
from meeting_audio.domain.sliding_window_slicer import SlidingWindowSlicer


@pytest.fixture
def default_config() -> PipelineConfig:
    """Default config: 16kHz, 2s window, 1.5s stride, 0.5s overlap."""
    return PipelineConfig(
        sample_rate=16000,
        window_duration_s=2.0,
        stride_s=1.5,
        ring_buffer_duration_s=30.0,
    )


@pytest.fixture
def small_config() -> PipelineConfig:
    """Small config for easier test arithmetic: 100Hz, 10-sample window, 6-sample stride."""
    return PipelineConfig(
        sample_rate=100,
        window_duration_s=0.1,   # 10 samples
        stride_s=0.06,           # 6 samples
        ring_buffer_duration_s=1.0,  # 100 samples
    )


class TestSlicerCreation:
    """Tests for SlidingWindowSlicer construction."""

    def test_create_slicer(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)
        assert slicer is not None

    def test_initial_state_no_slices(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)
        slices = slicer.next_slices()
        assert slices == []


class TestSlicerProducesSlices:
    """Tests for slice production from incoming audio data."""

    def test_no_slice_until_full_window(self, small_config: PipelineConfig) -> None:
        """No slice should be produced until we have a full window (10 samples)."""
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        # Write 9 samples — not enough for a 10-sample window.
        buf.write(np.ones(9, dtype=np.float32))
        slices = slicer.next_slices()
        assert slices == []

    def test_first_slice_at_full_window(self, small_config: PipelineConfig) -> None:
        """First slice when buffer has exactly one window's worth of data."""
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(10, dtype=np.float32))
        slices = slicer.next_slices()
        assert len(slices) == 1
        assert isinstance(slices[0], AudioSlice)
        assert slices[0].num_samples == 10

    def test_slice_content_matches_written_data(self, small_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        data = np.arange(10, dtype=np.float32)
        buf.write(data)
        slices = slicer.next_slices()
        np.testing.assert_array_equal(slices[0].samples, data)

    def test_second_slice_after_stride(self, small_config: PipelineConfig) -> None:
        """After one window + one stride, we should get a second slice."""
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        # First 10 samples → first slice
        buf.write(np.arange(10, dtype=np.float32))
        slicer.next_slices()

        # Write stride_samples more (6) → second slice
        buf.write(np.arange(10, 16, dtype=np.float32))
        slices = slicer.next_slices()
        assert len(slices) == 1
        # Second slice = samples [6..16), overlap with first slice at [6..10)
        expected = np.arange(6, 16, dtype=np.float32)
        np.testing.assert_array_equal(slices[0].samples, expected)

    def test_multiple_slices_in_one_call(self, small_config: PipelineConfig) -> None:
        """If enough data arrives at once, multiple slices can be produced in a single call."""
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        # Write 22 samples: enough for first window (10) + 2 strides (6+6=12)
        buf.write(np.arange(22, dtype=np.float32))
        slices = slicer.next_slices()
        # Should produce 3 slices: [0..10), [6..16), [12..22)
        assert len(slices) == 3

    def test_no_duplicate_slices(self, small_config: PipelineConfig) -> None:
        """Calling next_slices again without new data should return nothing."""
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(10, dtype=np.float32))
        slicer.next_slices()  # consume

        slices = slicer.next_slices()  # no new data
        assert slices == []


class TestSlicerTimestamps:
    """Tests for AudioSlice start_ms / end_ms correctness."""

    def test_first_slice_timestamps(self, small_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(10, dtype=np.float32))
        slices = slicer.next_slices()
        # 10 samples at 100 Hz → 100 ms
        assert slices[0].start_ms == 0
        assert slices[0].end_ms == 100

    def test_second_slice_timestamps_reflect_stride(self, small_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(16, dtype=np.float32))
        slices = slicer.next_slices()
        assert len(slices) == 2
        # First: 0-100ms, Second: 60-160ms
        assert slices[1].start_ms == 60
        assert slices[1].end_ms == 160

    def test_slice_sample_rate_from_config(self, small_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(10, dtype=np.float32))
        slices = slicer.next_slices()
        assert slices[0].sample_rate == 100


class TestSlicerReset:
    """Tests for slicer reset."""

    def test_reset_allows_re_slicing(self, small_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=small_config.ring_buffer_samples, sample_rate=100)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=small_config)

        buf.write(np.arange(10, dtype=np.float32))
        slicer.next_slices()

        slicer.reset()
        buf.reset()
        buf.write(np.arange(10, dtype=np.float32))
        slices = slicer.next_slices()
        assert len(slices) == 1
        assert slices[0].start_ms == 0
