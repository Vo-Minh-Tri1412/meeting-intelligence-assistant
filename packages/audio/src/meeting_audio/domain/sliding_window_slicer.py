"""Sliding-window slicer that produces AudioSlice objects from a RingBuffer.

The slicer tracks how far it has consumed via a monotonic read cursor
aligned to the RingBuffer's write_position.  Each call to ``next_slices``
returns zero or more new slices whose samples span ``window_samples`` and
advance by ``stride_samples``.
"""

from __future__ import annotations

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.ring_buffer import RingBuffer


class SlidingWindowSlicer:
    """Produces overlapping AudioSlice windows from a live RingBuffer.

    Parameters
    ----------
    ring_buffer : RingBuffer
        The source buffer to slice from.
    config : PipelineConfig
        Pipeline parameters that define window size, stride, and sample rate.
    """

    __slots__ = ("_buf", "_config", "_next_window_end")

    def __init__(self, ring_buffer: RingBuffer, config: PipelineConfig) -> None:
        self._buf = ring_buffer
        self._config = config
        # The write_position at which the *next* window's last sample lives.
        # Starts at window_samples — the first window needs that many samples.
        self._next_window_end: int = config.window_samples

    # ------------------------------------------------------------------

    def next_slices(self) -> list[AudioSlice]:
        """Return all new slices available since the last call.

        A slice is emitted every time the ring buffer's write_position
        advances past the next window boundary.  Multiple slices can be
        returned if a large chunk was written between calls.
        """
        slices: list[AudioSlice] = []
        window = self._config.window_samples
        stride = self._config.stride_samples
        sr = self._config.sample_rate

        while self._buf.write_position >= self._next_window_end:
            # Read the most recent `window` samples ending at _next_window_end.
            # But we need the samples that correspond to the specific window,
            # not just the tail of the buffer.
            samples = self._buf.read(window)
            if len(samples) < window:
                break  # not enough data (shouldn't happen due to guard above)

            # Calculate the offset for proper read positioning.
            # We need to read the window ending at _next_window_end.
            # The buffer's read() returns the most recent N samples.
            # We need samples from a specific position in the stream.
            start_sample = self._next_window_end - window
            start_ms = int(start_sample * 1000 / sr)
            end_ms = int(self._next_window_end * 1000 / sr)

            # For correct windowing, read the right portion from the buffer.
            # The buffer's write_position tells us the total written.
            # We want samples [start_sample, start_sample + window).
            # offset_from_tail = write_position - next_window_end
            # We need to read (offset_from_tail + window) samples and take
            # the first `window` of the tail.
            total_available = self._buf.write_position
            offset_from_tail = total_available - self._next_window_end
            read_amount = offset_from_tail + window
            raw = self._buf.read(read_amount)

            if len(raw) < read_amount:
                break  # buffer wrapped too far, data was overwritten

            # Extract the window: it's the first `window` samples of our read.
            window_samples = raw[:window].copy()

            audio_slice = AudioSlice(
                samples=window_samples,
                sample_rate=sr,
                start_ms=start_ms,
                end_ms=end_ms,
            )
            slices.append(audio_slice)
            self._next_window_end += stride

        return slices

    def reset(self) -> None:
        """Reset the slicer cursor so it begins from the next full window."""
        self._next_window_end = self._config.window_samples
