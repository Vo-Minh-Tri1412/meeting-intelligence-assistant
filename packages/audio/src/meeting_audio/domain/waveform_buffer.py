"""Chunked retention of source audio until VAD finalizes a speech interval."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math

import numpy as np
from numpy.typing import NDArray

from meeting_audio.domain.speech_segment import (
    DEFAULT_POST_ROLL_S,
    DEFAULT_PRE_ROLL_S,
    Float32Waveform,
    SpeechSegmentAudio,
    _finite_non_negative,
    _validate_sample_rate,
    _validated_waveform,
)


class AudioBufferError(RuntimeError):
    """Base error for invalid access to retained audio."""


class AudioWindowNotReadyError(AudioBufferError):
    """Raised when streaming audio needed for the requested post-roll has not arrived."""


class AudioDataUnavailableError(AudioBufferError):
    """Raised when required samples have already been discarded from the buffer."""


@dataclass(slots=True)
class _Chunk:
    start_sample: int
    waveform: Float32Waveform

    @property
    def end_sample(self) -> int:
        return self.start_sample + self.waveform.size


class WaveformBuffer:
    """Retain sequential mono float32 chunks on one absolute sample timeline.

    This buffer deliberately does not choose a fixed retention duration. The caller may
    discard audio only after it knows no in-flight VAD segment can still need it. That
    avoids silently truncating long speech segments or pre-roll.
    """

    def __init__(self, sample_rate: int) -> None:
        self.sample_rate = _validate_sample_rate(sample_rate)
        self._chunks: deque[_Chunk] = deque()
        self._base_sample = 0
        self._total_samples = 0
        self._finished = False

    @property
    def start_time_s(self) -> float:
        """Earliest retained time on the original stream timeline."""
        return self._base_sample / self.sample_rate

    @property
    def end_time_s(self) -> float:
        """End time of all audio appended so far on the original stream timeline."""
        return self._total_samples / self.sample_rate

    @property
    def retained_samples(self) -> int:
        return self._total_samples - self._base_sample

    @property
    def is_finished(self) -> bool:
        return self._finished

    def append(self, waveform: NDArray[np.generic] | object) -> None:
        """Append a chunk, copying input memory so the producer can safely reuse it."""
        if self._finished:
            raise AudioBufferError("cannot append after end-of-stream")
        samples = _validated_waveform(waveform)
        if samples.size == 0:
            return
        self._chunks.append(_Chunk(start_sample=self._total_samples, waveform=samples))
        self._total_samples += samples.size

    def finish(self) -> None:
        """Mark the true end of stream, permitting final post-roll clipping."""
        self._finished = True

    def discard_before(self, time_s: float) -> None:
        """Discard samples strictly before the sample boundary at time_s.

        Keep the earliest in-flight VAD segment minus its required pre-roll. This operation
        is irreversible; future crops that need discarded samples raise an explicit error.
        """
        time_s = float(time_s)
        if not math.isfinite(time_s) or time_s < 0.0:
            raise ValueError("time_s must be finite and non-negative")
        requested_sample = int(math.floor(time_s * self.sample_rate))
        if requested_sample > self._total_samples:
            raise ValueError("cannot discard beyond the end of appended audio")
        if requested_sample <= self._base_sample:
            return

        while self._chunks and self._chunks[0].end_sample <= requested_sample:
            self._chunks.popleft()
        if self._chunks and self._chunks[0].start_sample < requested_sample:
            first = self._chunks[0]
            drop_count = requested_sample - first.start_sample
            first.waveform = np.ascontiguousarray(first.waveform[drop_count:], dtype=np.float32).copy()
            first.start_sample = requested_sample
        self._base_sample = requested_sample

    def make_speech_segment_audio(
        self,
        start_time_s: float,
        end_time_s: float,
        *,
        pre_roll_s: float = DEFAULT_PRE_ROLL_S,
        post_roll_s: float = DEFAULT_POST_ROLL_S,
    ) -> SpeechSegmentAudio:
        """Build an ASR crop after VAD finalization without joining all stream history."""
        start = float(start_time_s)
        end = float(end_time_s)
        pre_roll = _finite_non_negative("pre_roll_s", pre_roll_s)
        post_roll = _finite_non_negative("post_roll_s", post_roll_s)
        if not math.isfinite(start) or not math.isfinite(end):
            raise ValueError("segment timestamps must be finite")
        if start < 0.0 or end <= start:
            raise ValueError("segment must satisfy 0 <= start_time_s < end_time_s")

        # Outward rounding preserves the complete half-open interval between sample edges.
        segment_start_sample = int(math.floor(start * self.sample_rate))
        segment_end_sample = int(math.ceil(end * self.sample_rate))
        if segment_end_sample <= segment_start_sample:
            raise ValueError("segment interval is shorter than one sample")
        if segment_end_sample > self._total_samples:
            if not self._finished:
                raise AudioWindowNotReadyError("speech interval extends beyond received audio")
            raise ValueError("segment interval exceeds end-of-stream")

        pre_samples = int(round(pre_roll * self.sample_rate))
        post_samples = int(round(post_roll * self.sample_rate))
        crop_start_sample = max(0, segment_start_sample - pre_samples)
        desired_end_sample = segment_end_sample + post_samples
        if desired_end_sample > self._total_samples and not self._finished:
            raise AudioWindowNotReadyError("post-roll audio has not arrived yet")
        crop_end_sample = min(desired_end_sample, self._total_samples)

        if crop_start_sample < self._base_sample:
            raise AudioDataUnavailableError(
                "required pre-roll or speech samples were discarded from the waveform buffer"
            )
        crop = self._copy_range(crop_start_sample, crop_end_sample)
        return SpeechSegmentAudio(
            waveform=crop,
            sample_rate=self.sample_rate,
            speech_start_time_s=start,
            speech_end_time_s=end,
            crop_start_time_s=crop_start_sample / self.sample_rate,
            crop_end_time_s=crop_end_sample / self.sample_rate,
        )

    def _copy_range(self, start_sample: int, end_sample: int) -> Float32Waveform:
        if start_sample < self._base_sample or end_sample > self._total_samples:
            raise AudioDataUnavailableError("requested audio range is not retained")
        parts: list[Float32Waveform] = []
        for chunk in self._chunks:
            if chunk.end_sample <= start_sample:
                continue
            if chunk.start_sample >= end_sample:
                break
            left = max(start_sample, chunk.start_sample) - chunk.start_sample
            right = min(end_sample, chunk.end_sample) - chunk.start_sample
            if left < right:
                parts.append(chunk.waveform[left:right])
        if not parts:
            raise AudioDataUnavailableError("requested audio range is empty or unavailable")
        result = np.concatenate(parts).astype(np.float32, copy=False)
        expected = end_sample - start_sample
        if result.size != expected:
            raise AudioDataUnavailableError("audio chunks are discontinuous or incomplete")
        return np.ascontiguousarray(result, dtype=np.float32)
