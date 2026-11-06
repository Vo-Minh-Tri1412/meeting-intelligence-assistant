"""Primary SpeakerDiarizerPort adapter backed by pyannote/WeSpeaker embeddings and OnlineSpeakerRegistry."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import numpy as np

from meeting_audio.adapters.diarization.embedding_extractors import (
    PretrainedSpeakerEmbeddingExtractor,
)
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speaker_embedding import SpeakerEmbeddingExtractorPort

DiarizerBackendCallable = Callable[[np.ndarray, int], tuple[str | None, float] | SpeakerResult]


def segment_slice_into_turns(
    audio_slice: AudioSlice,
    extractor: SpeakerEmbeddingExtractorPort,
    registry: OnlineSpeakerRegistry,
    *,
    subwindow_ms: int = 500,
    step_ms: int = 250,
) -> list[SpeakerTurn]:
    """Segment ``audio_slice`` into contiguous speaker turns using sliding sub-windows."""
    if audio_slice.num_samples == 0 or audio_slice.duration_ms <= 0:
        return []

    if audio_slice.duration_ms <= subwindow_ms:
        emb = extractor.extract(audio_slice)
        res = registry.assign(emb)
        if res.speaker_id is None and res.confidence == 0.0:
            return []
        return [
            SpeakerTurn(
                start_ms=audio_slice.start_ms,
                end_ms=audio_slice.end_ms,
                speaker_id=res.speaker_id,
                confidence=res.confidence,
                is_overlap=(emb is not None and res.speaker_id is None),
            )
        ]

    sr = audio_slice.sample_rate
    sub_samples = max(1, (sr * subwindow_ms) // 1000)
    step_samples = max(1, (sr * step_ms) // 1000)
    total_samples = audio_slice.num_samples

    raw_turns: list[SpeakerTurn] = []
    pos = 0
    while pos < total_samples:
        end_pos = min(total_samples, pos + sub_samples)
        if total_samples - end_pos < step_samples // 2:
            end_pos = total_samples

        sub_start_ms = audio_slice.start_ms + int(round((pos * 1000.0) / float(sr)))
        sub_end_ms = audio_slice.start_ms + int(round((end_pos * 1000.0) / float(sr)))
        if sub_end_ms > sub_start_ms:
            sub_slice = AudioSlice(
                samples=audio_slice.samples[pos:end_pos],
                sample_rate=sr,
                start_ms=sub_start_ms,
                end_ms=sub_end_ms,
            )
            emb = extractor.extract(sub_slice)
            res = registry.assign(emb)
            is_overlap = emb is not None and res.speaker_id is None
            if res.speaker_id is not None or is_overlap:
                raw_turns.append(
                    SpeakerTurn(
                        start_ms=sub_start_ms,
                        end_ms=sub_end_ms,
                        speaker_id=res.speaker_id,
                        confidence=res.confidence,
                        is_overlap=is_overlap,
                    )
                )

        if end_pos >= total_samples:
            break
        pos += step_samples

    return _merge_adjacent_turns(raw_turns)


def _merge_adjacent_turns(turns: list[SpeakerTurn]) -> list[SpeakerTurn]:
    """Merge adjacent or overlapping sub-window turns that share the same speaker attribution."""
    if not turns:
        return []

    merged: list[SpeakerTurn] = [turns[0]]
    for current in turns[1:]:
        prev = merged[-1]
        if (
            prev.speaker_id == current.speaker_id
            and prev.is_overlap == current.is_overlap
            and current.start_ms <= prev.end_ms
        ):
            total_dur = max(1, (prev.duration_ms + current.duration_ms))
            weighted_conf = (
                prev.confidence * prev.duration_ms + current.confidence * current.duration_ms
            ) / float(total_dur)
            merged[-1] = SpeakerTurn(
                start_ms=prev.start_ms,
                end_ms=max(prev.end_ms, current.end_ms),
                speaker_id=prev.speaker_id,
                confidence=max(0.0, min(1.0, weighted_conf)),
                is_overlap=prev.is_overlap,
            )
        else:
            start_ms = max(current.start_ms, prev.end_ms) if current.start_ms < prev.end_ms else current.start_ms
            if current.end_ms > start_ms:
                merged.append(
                    SpeakerTurn(
                        start_ms=start_ms,
                        end_ms=current.end_ms,
                        speaker_id=current.speaker_id,
                        confidence=current.confidence,
                        is_overlap=current.is_overlap,
                    )
                )
    return merged


class PyannoteDiarizer(SpeakerDiarizerPort):
    """Deep neural speaker diarization adapter with online cosine-centroid tracking."""

    def __init__(
        self,
        model_name: str = "pyannote/speaker-diarization-3.1",
        *,
        energy_threshold: float = 0.02,
        default_speaker_id: str = "speaker-01",
        backend: DiarizerBackendCallable | None = None,
        extractor: SpeakerEmbeddingExtractorPort | None = None,
        registry: OnlineSpeakerRegistry | None = None,
        subwindow_ms: int = 500,
        step_ms: int = 250,
    ) -> None:
        self.model_name = model_name
        self.energy_threshold = energy_threshold
        self.default_speaker_id = default_speaker_id
        self._backend = backend
        self._subwindow_ms = subwindow_ms
        self._step_ms = step_ms

        prefix = (
            default_speaker_id[:-3]
            if default_speaker_id.endswith("-01") and len(default_speaker_id) > 3
            else "speaker"
        )
        self._extractor = extractor or PretrainedSpeakerEmbeddingExtractor(
            energy_threshold=energy_threshold,
        )
        self._registry = registry or OnlineSpeakerRegistry(speaker_prefix=prefix)
        self._pipeline: Any = None

    @property
    def registry(self) -> OnlineSpeakerRegistry:
        """Session-scoped online speaker centroid registry."""
        return self._registry

    @property
    def extractor(self) -> SpeakerEmbeddingExtractorPort:
        """Speaker embedding extractor used by this diarizer."""
        return self._extractor

    def reset_session(self) -> None:
        """Clear all registered speaker centroids for a new meeting session."""
        self._registry.reset()

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        """Identify the dominant speaker in an AudioSlice via online embedding clustering."""
        if audio_slice.num_samples == 0:
            return SpeakerResult(speaker_id=None, confidence=0.0)

        rms = float(np.sqrt(np.mean(np.square(audio_slice.samples, dtype=np.float64))))
        if rms < self.energy_threshold:
            return SpeakerResult(speaker_id=None, confidence=0.0)

        if self._backend is not None:
            out = self._backend(audio_slice.samples, audio_slice.sample_rate)
            if isinstance(out, SpeakerResult):
                return out
            speaker_id, conf = out
            return SpeakerResult(
                speaker_id=speaker_id,
                confidence=max(0.0, min(float(conf), 1.0)),
            )

        emb = self._extractor.extract(audio_slice)
        return self._registry.assign(emb)

    async def diarize_turns(self, audio_slice: AudioSlice) -> list[SpeakerTurn]:
        """Segment ``audio_slice`` into time-bounded speaker turns."""
        if audio_slice.num_samples == 0:
            return []

        if self._backend is not None:
            res = await self.diarize(audio_slice)
            if res.speaker_id is None and res.confidence == 0.0:
                return []
            return [
                SpeakerTurn(
                    start_ms=audio_slice.start_ms,
                    end_ms=audio_slice.end_ms,
                    speaker_id=res.speaker_id,
                    confidence=res.confidence,
                )
            ]

        return segment_slice_into_turns(
            audio_slice,
            self._extractor,
            self._registry,
            subwindow_ms=self._subwindow_ms,
            step_ms=self._step_ms,
        )
