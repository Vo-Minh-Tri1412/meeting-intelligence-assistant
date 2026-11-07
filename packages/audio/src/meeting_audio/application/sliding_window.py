"""Sliding window slicer for real-time audio pipeline.

Slices streaming audio from a RingBuffer into fixed-duration AudioSlice windows
with configurable stride and overlap. Provides tail draining with zero-padding
for meeting closure.
"""

import numpy as np

from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig


class SlidingWindowSlicer:
    """Consumes audio from a RingBuffer and generates overlapping AudioSlice instances.

    Parameters
    ----------
    ring_buffer : RingBuffer
        The underlying circular buffer accumulating raw PCM audio samples.
    config : PipelineConfig | None
        Configuration specifying sample_rate, window_duration_s, stride_s, etc.
    """

    def __init__(
        self,
        ring_buffer: RingBuffer,
        config: PipelineConfig | None = None,
    ) -> None:
        self._ring_buffer = ring_buffer
        self._config = config or PipelineConfig(sample_rate=ring_buffer.sample_rate)
        if self._config.sample_rate != self._ring_buffer.sample_rate:
            raise ValueError(
                f"config.sample_rate ({self._config.sample_rate}) must match "
                f"ring_buffer.sample_rate ({self._ring_buffer.sample_rate})"
            )

        self._window_samples = self._config.window_samples
        self._stride_samples = self._config.stride_samples
        self._overlap_samples = self._config.overlap_samples
        self._sample_rate = self._config.sample_rate

        # Track expected read pointer to detect buffer overflow discontinuities (F-02)
        # and highest sample index already covered by a committed window (F-09).
        self._expected_read_pointer: int = self._ring_buffer.read_pointer
        self._max_window_end_sample: int = self._ring_buffer.read_pointer

    @property
    def config(self) -> PipelineConfig:
        return self._config

    @property
    def ring_buffer(self) -> RingBuffer:
        return self._ring_buffer

    @property
    def current_start_sample(self) -> int:
        return self._ring_buffer.read_pointer

    def consume_discontinuity(self) -> bool:
        """Return True once if RingBuffer dropped unread samples since last check/commit."""
        current_read = self._ring_buffer.read_pointer
        if current_read > self._expected_read_pointer:
            self._expected_read_pointer = current_read
            return True
        return False

    def peek_next_slice(self) -> tuple[AudioSlice, bool] | None:
        """Inspect the next complete window without advancing the ring buffer read pointer.

        Returns `(audio_slice, had_discontinuity)` if at least `window_samples`
        are available, or `None` otherwise.
        """
        if self._ring_buffer.available_samples < self._window_samples:
            return None

        start_sample = self._ring_buffer.read_pointer
        had_discontinuity = start_sample > self._expected_read_pointer
        samples = self._ring_buffer.peek(self._window_samples, offset=0)

        start_ms = int(start_sample * 1000 / self._sample_rate)
        end_ms = int((start_sample + self._window_samples) * 1000 / self._sample_rate)

        audio_slice = AudioSlice(
            samples=samples,
            sample_rate=self._sample_rate,
            start_ms=start_ms,
            end_ms=end_ms,
        )
        return audio_slice, had_discontinuity

    def commit_slice(self) -> None:
        """Advance the ring buffer by one stride after a peeked slice is processed."""
        start_sample = self._ring_buffer.read_pointer
        self._ring_buffer.advance_read(self._stride_samples)
        self._max_window_end_sample = max(
            self._max_window_end_sample, start_sample + self._window_samples
        )
        self._expected_read_pointer = self._ring_buffer.read_pointer

    def next_slices(self) -> list[AudioSlice]:
        """Produce all complete audio slice windows currently available in the buffer.

        Each slice has duration == config.window_duration_s.
        The buffer read position is advanced by config.stride_samples per slice,
        preserving an overlap of config.overlap_s between consecutive slices.
        """
        slices: list[AudioSlice] = []

        while (peeked := self.peek_next_slice()) is not None:
            audio_slice, _ = peeked
            slices.append(audio_slice)
            self.commit_slice()

        return slices

    def drain_tail(self, zero_pad: bool = True) -> AudioSlice | None:
        """Drain any remaining unfinalized speech upon meeting closure.

        If leftover samples exist in the buffer and contain new audio beyond
        the last committed window:
        - Drains remaining samples, zero-padding `samples` to window_samples if zero_pad is True.
        - Emits a final AudioSlice whose `end_ms` reflects the real audio duration (`actual_avail`).
        Returns None if no new audio remains in the buffer.
        """
        tail = self._peek_tail(zero_pad=zero_pad)
        if self._ring_buffer.available_samples == 0:
            return tail
        self._ring_buffer.drain(zero_pad=False)
        if tail is not None:
            self._max_window_end_sample = self._ring_buffer.write_pointer
        self._expected_read_pointer = self._ring_buffer.read_pointer
        return tail

    def _peek_tail(self, zero_pad: bool = True) -> AudioSlice | None:
        """Prepare the existing tail without consuming audio (single pipeline writer)."""
        actual_avail = self._ring_buffer.available_samples
        if actual_avail == 0 or self._ring_buffer.write_pointer <= self._max_window_end_sample:
            return None
        start_sample = self._ring_buffer.read_pointer
        samples = self._ring_buffer.peek(actual_avail, offset=0)
        if zero_pad and len(samples) < self._window_samples:
            samples = np.pad(samples, (0, self._window_samples - len(samples)))
        return AudioSlice(
            samples=samples,
            sample_rate=self._sample_rate,
            start_ms=int(start_sample * 1000 / self._sample_rate),
            end_ms=int((start_sample + actual_avail) * 1000 / self._sample_rate),
        )

    def reset(self) -> None:
        """Reset the slicer offset and ring buffer."""
        self._ring_buffer.reset()
        self._expected_read_pointer = 0
        self._max_window_end_sample = 0
