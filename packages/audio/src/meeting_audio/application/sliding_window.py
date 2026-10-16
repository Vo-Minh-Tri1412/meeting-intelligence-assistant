"""Sliding window slicer for real-time audio pipeline.

Slices streaming audio from a RingBuffer into fixed-duration AudioSlice windows
with configurable stride and overlap. Provides tail draining with zero-padding
for meeting closure.
"""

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

        self._window_samples = self._config.window_samples
        self._stride_samples = self._config.stride_samples
        self._overlap_samples = self._config.overlap_samples
        self._sample_rate = self._config.sample_rate

        # Monotonic sample offset of the current slice window start relative to audio origin
        self._current_start_sample: int = 0

    @property
    def config(self) -> PipelineConfig:
        return self._config

    @property
    def ring_buffer(self) -> RingBuffer:
        return self._ring_buffer

    @property
    def current_start_sample(self) -> int:
        return self._current_start_sample

    def next_slices(self) -> list[AudioSlice]:
        """Produce all complete audio slice windows currently available in the buffer.

        Each slice has duration == config.window_duration_s.
        The buffer read position is advanced by config.stride_samples per slice,
        preserving an overlap of config.overlap_s between consecutive slices.
        """
        slices: list[AudioSlice] = []

        while self._ring_buffer.available_samples >= self._window_samples:
            samples = self._ring_buffer.peek(self._window_samples, offset=0)

            start_ms = int(self._current_start_sample * 1000 / self._sample_rate)
            end_ms = int(
                (self._current_start_sample + self._window_samples) * 1000 / self._sample_rate
            )

            audio_slice = AudioSlice(
                samples=samples,
                sample_rate=self._sample_rate,
                start_ms=start_ms,
                end_ms=end_ms,
            )
            slices.append(audio_slice)

            # Advance buffer by stride to maintain overlap for the next window
            self._ring_buffer.advance_read(self._stride_samples)
            self._current_start_sample += self._stride_samples

        return slices

    def drain_tail(self, zero_pad: bool = True) -> AudioSlice | None:
        """Drain any remaining unfinalized speech upon meeting closure.

        If leftover samples exist in the buffer:
        - Drains remaining samples, zero-padding to window_samples if zero_pad is True.
        - Emits a final AudioSlice.
        Returns None if no audio remains in the buffer.
        """
        if self._ring_buffer.available_samples == 0:
            return None

        actual_avail = self._ring_buffer.available_samples
        if zero_pad:
            samples = self._ring_buffer.drain(min_samples=self._window_samples, zero_pad=True)
            duration_samples = self._window_samples
        else:
            samples = self._ring_buffer.drain(zero_pad=False)
            duration_samples = len(samples)

        start_ms = int(self._current_start_sample * 1000 / self._sample_rate)
        end_ms = int((self._current_start_sample + duration_samples) * 1000 / self._sample_rate)

        slice_ = AudioSlice(
            samples=samples,
            sample_rate=self._sample_rate,
            start_ms=start_ms,
            end_ms=end_ms,
        )

        self._current_start_sample += actual_avail
        return slice_

    def reset(self) -> None:
        """Reset the slicer offset and ring buffer."""
        self._current_start_sample = 0
        self._ring_buffer.reset()
