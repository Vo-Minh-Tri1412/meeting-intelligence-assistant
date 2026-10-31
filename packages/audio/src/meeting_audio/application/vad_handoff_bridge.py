"""Bridge connecting Layer 1 RingBuffer/AudioSlice with Layer 2 VADIngestAdapter and SpeechSegmentAudio."""

from __future__ import annotations

import math
from typing import Generic, Protocol, TypeVar

import numpy as np

from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speech_segment import SpeechSegmentAudio

TSpan = TypeVar("TSpan")


class VADIngestPort(Protocol[TSpan]):
    """Structural protocol matching Quân's VADIngestAdapter."""

    def feed(self, samples: np.ndarray, first_sample_index: int) -> list[TSpan]:
        """Feed contiguous samples starting at absolute sample index."""
        ...

    def resync(self, next_first_sample_index: int) -> None:
        """Flush active VAD state on ring-buffer overflow and resync sample cursor."""
        ...

    def flush(self) -> list[TSpan]:
        """Flush remaining buffered frames at end-of-stream."""
        ...


def speech_segment_to_audio_slice(
    segment: SpeechSegmentAudio,
    *,
    expected_sample_rate: int | None = 16_000,
) -> AudioSlice:
    """Convert a SpeechSegmentAudio crop into a Layer 1 AudioSlice."""
    if expected_sample_rate is not None and segment.sample_rate != expected_sample_rate:
        raise ValueError(
            f"AudioSlice requires sample_rate={expected_sample_rate} Hz, got {segment.sample_rate} Hz"
        )
    start_ms = round(segment.crop_start_time_s * 1000.0)
    end_ms = round(segment.crop_end_time_s * 1000.0)
    if segment.waveform.size > 0 and end_ms <= start_ms:
        start_ms = int(math.floor(segment.crop_start_time_s * 1000.0))
        end_ms = max(start_ms + 1, int(math.ceil(segment.crop_end_time_s * 1000.0)))
    return AudioSlice(
        samples=segment.waveform.copy(),
        sample_rate=segment.sample_rate,
        start_ms=start_ms,
        end_ms=end_ms,
    )


class RingBufferVADCoordinator(Generic[TSpan]):
    """Pump unread samples from a RingBuffer into a VADIngestAdapter with overflow resync."""

    def __init__(self, ring_buffer: RingBuffer, vad_ingest: VADIngestPort[TSpan]) -> None:
        self._ring_buffer = ring_buffer
        self._vad_ingest = vad_ingest
        self._expected_sample_index: int = ring_buffer.read_pointer

    def pump_available(self, max_samples: int | None = None) -> list[TSpan]:
        """Read unread samples from RingBuffer and feed them to VADIngestAdapter.

        Automatically invokes vad_ingest.resync(first_sample_index) if RingBuffer
        overwrote unread samples since the previous pump.
        """
        if max_samples is not None and max_samples <= 0:
            raise ValueError("max_samples must be strictly positive")

        avail = self._ring_buffer.available_samples
        if avail <= 0:
            return []

        n_read = avail if max_samples is None else min(avail, max_samples)

        first_sample_index = self._ring_buffer.read_pointer
        if first_sample_index != self._expected_sample_index:
            self._vad_ingest.resync(first_sample_index)

        samples = self._ring_buffer.read(n_read, advance=True)
        self._expected_sample_index = first_sample_index + int(samples.size)
        return self._vad_ingest.feed(samples, first_sample_index)

    def flush(self) -> list[TSpan]:
        """Pump any remaining samples and flush the VAD ingest adapter."""
        spans = self.pump_available()
        spans.extend(self._vad_ingest.flush())
        return spans
