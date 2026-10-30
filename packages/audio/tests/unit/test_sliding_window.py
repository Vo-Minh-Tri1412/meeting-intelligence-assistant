"""Unit tests for SlidingWindowSlicer in application layer."""

import numpy as np
import pytest

from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.application.sliding_window import SlidingWindowSlicer
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig


@pytest.fixture
def default_config() -> PipelineConfig:
    return PipelineConfig(
        sample_rate=16000,
        window_duration_s=2.0,
        stride_s=1.5,
        ring_buffer_duration_s=30.0,
    )


class TestSlidingWindowSlicer:
    """Tests for SlidingWindowSlicer windowing, overlap, and timestamps."""

    def test_overlap_and_window_duration(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        # Write exactly 2.0s of audio (32,000 samples)
        audio_1 = np.arange(32000, dtype=np.float32)
        buf.write(audio_1)

        slices = slicer.next_slices()
        assert len(slices) == 1
        s1 = slices[0]
        assert isinstance(s1, AudioSlice)
        assert s1.sample_rate == 16000
        assert s1.start_ms == 0
        assert s1.end_ms == 2000
        assert s1.duration_ms == 2000
        assert s1.num_samples == 32000
        np.testing.assert_array_equal(s1.samples, audio_1)

        # Write another 1.5s (24,000 samples) -> now buffer has enough for second 2.0s window
        audio_2 = np.arange(32000, 56000, dtype=np.float32)
        buf.write(audio_2)

        slices_2 = slicer.next_slices()
        assert len(slices_2) == 1
        s2 = slices_2[0]
        assert s2.start_ms == 1500
        assert s2.end_ms == 3500
        assert s2.duration_ms == 2000
        assert s2.num_samples == 32000

        # Check overlap: last 0.5s (8,000 samples) of s1 MUST equal first 0.5s of s2
        # s1 overlap region: [24000..32000]
        # s2 overlap region: [0..8000] (which corresponds to global [24000..32000])
        np.testing.assert_array_equal(s1.samples[24000:], s2.samples[:8000])

    def test_multi_stride_burst_ingestion(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        # Write 5.0s of audio at once:
        # 32000 (first 2.0s) + 24000 (1.5s stride -> 3.5s) + 24000 (1.5s stride -> 5.0s) = 80,000 samples
        total_samples = 80000
        audio = np.arange(total_samples, dtype=np.float32)
        buf.write(audio)

        slices = slicer.next_slices()
        assert len(slices) == 3

        # Slice 0: [0ms, 2000ms]
        assert slices[0].start_ms == 0
        assert slices[0].end_ms == 2000

        # Slice 1: [1500ms, 3500ms]
        assert slices[1].start_ms == 1500
        assert slices[1].end_ms == 3500

        # Slice 2: [3000ms, 5000ms]
        assert slices[2].start_ms == 3000
        assert slices[2].end_ms == 5000

        # Buffer should have consumed 3 strides: remaining is 80000 - 3*24000 = 8000 samples
        assert buf.available_samples == 8000

    def test_no_slices_when_insufficient_samples(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        # Write 1.9s of audio (30,400 samples < 32,000)
        buf.write(np.ones(30400, dtype=np.float32))
        assert slicer.next_slices() == []


class TestSlidingWindowDrainTail:
    """Tests for meeting termination tail drain with zero-padding."""

    def test_drain_tail_with_zero_padding(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        # Write 2.5s of audio (40,000 samples)
        # 1 full slice [0..32000) is produced; 8000 samples remain unread
        buf.write(np.arange(1, 40001, dtype=np.float32))
        initial_slices = slicer.next_slices()
        assert len(initial_slices) == 1

        # Now meeting closes: drain the remaining tail
        tail_slice = slicer.drain_tail(zero_pad=True)
        assert tail_slice is not None
        assert tail_slice.num_samples == 32000  # Padded to full 2.0s window
        assert tail_slice.start_ms == 1500
        # F-09: end_ms reflects the 16,000 real samples (1.0s), not the padded window
        assert tail_slice.end_ms == 2500

        # The first 16,000 samples of tail should match the audio from sample 24,000 to 40,000
        # (24,000 because previous slice advanced by stride 24,000)
        expected_audio = np.arange(24001, 40001, dtype=np.float32)
        np.testing.assert_array_equal(tail_slice.samples[:16000], expected_audio)
        # Remainder must be zero-padded
        np.testing.assert_array_equal(tail_slice.samples[16000:], np.zeros(16000, dtype=np.float32))

        # Buffer is now empty
        assert buf.available_samples == 0
        assert slicer.drain_tail() is None

    def test_drain_tail_when_empty_returns_none(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)
        assert slicer.drain_tail() is None

    def test_reset_slicer(self, default_config: PipelineConfig) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        buf.write(np.ones(32000, dtype=np.float32))
        slicer.next_slices()
        assert slicer.current_start_sample == 24000

        slicer.reset()
        assert slicer.current_start_sample == 0
        assert buf.available_samples == 0

    def test_drain_tail_skips_pure_overlap_when_no_new_samples_arrived(
        self, default_config: PipelineConfig
    ) -> None:
        """F-09: the overlap left by the last window is not new audio; no extra inference."""
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)

        buf.write(np.ones(32000, dtype=np.float32))
        assert len(slicer.next_slices()) == 1
        assert buf.available_samples == 8000  # overlap, already inside slice 0

        assert slicer.drain_tail(zero_pad=True) is None
        assert buf.available_samples == 0

    def test_drain_tail_without_padding_uses_real_duration(
        self, default_config: PipelineConfig
    ) -> None:
        buf = RingBuffer(capacity=default_config.ring_buffer_samples, sample_rate=16000)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=default_config)
        buf.write(np.ones(8000, dtype=np.float32))  # 0.5s, never sliced

        tail = slicer.drain_tail(zero_pad=False)
        assert tail is not None
        assert tail.num_samples == 8000
        assert (tail.start_ms, tail.end_ms) == (0, 500)


class TestSlidingWindowOverflowTimeline:
    """F-02: timestamps follow the ring buffer's absolute read position."""

    @staticmethod
    def _small_setup() -> tuple[RingBuffer, SlidingWindowSlicer]:
        cfg = PipelineConfig(
            sample_rate=1000, window_duration_s=2.0, stride_s=1.5, ring_buffer_duration_s=3.0
        )
        buf = RingBuffer(capacity=cfg.ring_buffer_samples, sample_rate=1000)
        return buf, SlidingWindowSlicer(ring_buffer=buf, config=cfg)

    def test_peek_reports_discontinuity_and_true_start_after_overflow(self) -> None:
        buf, slicer = self._small_setup()
        # 4500 samples into a 3000-sample buffer: the first 1500 are dropped
        buf.write(np.arange(4500, dtype=np.float32))

        peeked = slicer.peek_next_slice()
        assert peeked is not None
        audio_slice, had_discontinuity = peeked
        assert had_discontinuity is True
        assert (audio_slice.start_ms, audio_slice.end_ms) == (1500, 3500)
        np.testing.assert_array_equal(audio_slice.samples, np.arange(1500, 3500, dtype=np.float32))
        assert buf.read_pointer == 1500  # peek does not consume

        slicer.commit_slice()
        assert buf.read_pointer == 3000
        assert slicer.peek_next_slice() is None  # 1500 left < 2000 window

    def test_peek_twice_without_commit_returns_same_window(self) -> None:
        buf, slicer = self._small_setup()
        buf.write(np.arange(2000, dtype=np.float32))
        first = slicer.peek_next_slice()
        second = slicer.peek_next_slice()
        assert first is not None and second is not None
        assert first[0].start_ms == second[0].start_ms == 0
        assert first[1] is False and second[1] is False

    def test_next_slices_timestamps_follow_read_pointer_after_overflow(self) -> None:
        buf, slicer = self._small_setup()
        buf.write(np.arange(2000, dtype=np.float32))
        assert [s.start_ms for s in slicer.next_slices()] == [0]
        # read_pointer=1500; 500 unread + 4000 new = 4500 > 3000 -> 1500 dropped
        buf.write(np.arange(2000, 6000, dtype=np.float32))
        assert buf.read_pointer == 3000
        slices = slicer.next_slices()
        assert [s.start_ms for s in slices] == [3000]
        np.testing.assert_array_equal(slices[0].samples, np.arange(3000, 5000, dtype=np.float32))

    def test_consume_discontinuity_reports_once(self) -> None:
        buf, slicer = self._small_setup()
        assert slicer.consume_discontinuity() is False
        buf.write(np.arange(3500, dtype=np.float32))  # 500 dropped
        assert slicer.consume_discontinuity() is True
        assert slicer.consume_discontinuity() is False
