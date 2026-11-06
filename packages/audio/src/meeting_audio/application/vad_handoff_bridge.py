"""Bridge connecting Layer 1 RingBuffer/AudioSlice with Layer 2 VADIngestAdapter and SpeechSegmentAudio."""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any, Generic, Protocol, TypeVar, cast

import numpy as np

from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.application.word_speaker_aligner import (
    AttributedWord,
    assign_speakers_to_words,
)
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.domain.speech_segment import SpeechSegmentAudio
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort

TSpan = TypeVar("TSpan")


class ProjectedWordProtocol(Protocol):
    """Structural protocol matching Quân's ASR ProjectedWord dataclass."""

    @property
    def text(self) -> str: ...

    @property
    def start_s(self) -> float | None: ...

    @property
    def end_s(self) -> float | None: ...

    @property
    def confidence(self) -> float | None: ...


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


def projected_words_to_word_results(
    projected_words: Sequence[ProjectedWordProtocol],
    *,
    fallback_start_ms: int = 0,
    default_duration_ms: int = 120,
) -> list[WordResult]:
    """Convert Quân's ASR ProjectedWord sequence (seconds) into Layer 1 WordResult tokens (ms)."""
    results: list[WordResult] = []
    cursor_ms = max(0, fallback_start_ms)
    for pw in projected_words:
        token = pw.text.strip()
        if not token:
            continue
        start_ms = (
            max(0, int(round(pw.start_s * 1000.0)))
            if pw.start_s is not None
            else cursor_ms
        )
        end_ms = (
            max(start_ms, int(round(pw.end_s * 1000.0)))
            if pw.end_s is not None
            else start_ms + max(1, default_duration_ms)
        )
        conf = (
            max(0.0, min(1.0, float(pw.confidence)))
            if pw.confidence is not None
            else 1.0
        )
        results.append(
            WordResult(
                word=token,
                start_ms=start_ms,
                end_ms=end_ms,
                confidence=conf,
            )
        )
        cursor_ms = end_ms
    return results


async def diarize_speech_segment(
    segment: SpeechSegmentAudio,
    diarizer: SpeakerDiarizerPort,
    *,
    use_tight_speech_bounds: bool = True,
) -> SpeakerResult:
    """Run speaker diarization on a VAD-cropped SpeechSegmentAudio."""
    audio_slice = _segment_to_diarization_slice(
        segment, use_tight_speech_bounds=use_tight_speech_bounds
    )
    return await diarizer.diarize(audio_slice)


async def diarize_speech_segment_words(
    segment: SpeechSegmentAudio,
    diarizer: SpeakerDiarizerPort,
    words: Sequence[WordResult | ProjectedWordProtocol],
    *,
    min_overlap_ratio: float = 0.25,
    ambiguity_margin_ratio: float = 0.15,
) -> tuple[list[SpeakerTurn], list[AttributedWord]]:
    """Segment a SpeechSegmentAudio into speaker turns and attribute ASR words."""
    audio_slice = speech_segment_to_audio_slice(segment, expected_sample_rate=None)
    turns = await diarizer.diarize_turns(audio_slice)

    normalized_words: list[WordResult] = []
    if words:
        first = words[0]
        if isinstance(first, WordResult):
            normalized_words = [w for w in words if isinstance(w, WordResult)]
        else:
            normalized_words = projected_words_to_word_results(
                [w for w in words if not isinstance(w, WordResult)],
                fallback_start_ms=audio_slice.start_ms,
            )

    attributed = assign_speakers_to_words(
        normalized_words,
        turns,
        min_overlap_ratio=min_overlap_ratio,
        ambiguity_margin_ratio=ambiguity_margin_ratio,
    )
    return turns, attributed


def _segment_to_diarization_slice(
    segment: SpeechSegmentAudio,
    *,
    use_tight_speech_bounds: bool,
) -> AudioSlice:
    if not use_tight_speech_bounds:
        return speech_segment_to_audio_slice(segment, expected_sample_rate=None)

    sr = segment.sample_rate
    pre_roll_s = max(0.0, segment.speech_start_time_s - segment.crop_start_time_s)
    speech_dur_s = max(0.0, segment.speech_end_time_s - segment.speech_start_time_s)
    start_idx = min(int(segment.waveform.size), max(0, int(round(pre_roll_s * sr))))
    end_idx = min(
        int(segment.waveform.size),
        start_idx + max(1, int(round(speech_dur_s * sr))),
    )
    tight_wave = segment.waveform[start_idx:end_idx]
    if tight_wave.size == 0:
        return speech_segment_to_audio_slice(segment, expected_sample_rate=None)

    start_ms = int(round(segment.speech_start_time_s * 1000.0))
    end_ms = max(start_ms + 1, int(round(segment.speech_end_time_s * 1000.0)))
    return AudioSlice(
        samples=tight_wave.copy(),
        sample_rate=sr,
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
        spans: list[TSpan] = []
        if first_sample_index != self._expected_sample_index:
            # The existing VAD adapter returns finalized old-epoch spans. Legacy
            # structural adapters return None; preserve compatibility with both
            # without changing the public VADIngestPort signature.
            finalized = cast(Any, self._vad_ingest).resync(first_sample_index)
            if finalized is not None:
                spans.extend(finalized)

        samples = self._ring_buffer.read(n_read, advance=True)
        self._expected_sample_index = first_sample_index + int(samples.size)
        spans.extend(self._vad_ingest.feed(samples, first_sample_index))
        return spans

    def flush(self) -> list[TSpan]:
        """Pump any remaining samples and flush the VAD ingest adapter."""
        spans = self.pump_available()
        spans.extend(self._vad_ingest.flush())
        return spans
