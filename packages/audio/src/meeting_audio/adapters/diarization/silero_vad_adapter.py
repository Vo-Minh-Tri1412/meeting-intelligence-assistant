"""CPU fallback SpeakerDiarizerPort adapter backed by Silero VAD / Spectral Embedding + OnlineSpeakerRegistry."""

from __future__ import annotations

import numpy as np

from meeting_audio.adapters.diarization.embedding_extractors import (
    AcousticSpectralEmbeddingExtractor,
)
from meeting_audio.adapters.diarization.pyannote_adapter import (
    DiarizerBackendCallable,
    segment_slice_into_turns,
)
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speaker_embedding import SpeakerEmbeddingExtractorPort


class SileroVadDiarizer(SpeakerDiarizerPort):
    """Lightweight CPU-friendly VAD + spectral embedding diarization adapter."""

    def __init__(
        self,
        *,
        default_speaker_id: str = "speaker-01",
        energy_threshold: float = 0.02,
        backend: DiarizerBackendCallable | None = None,
        extractor: SpeakerEmbeddingExtractorPort | None = None,
        registry: OnlineSpeakerRegistry | None = None,
        subwindow_ms: int = 500,
        step_ms: int = 250,
    ) -> None:
        self.default_speaker_id = default_speaker_id
        self.energy_threshold = energy_threshold
        self._backend = backend
        self._subwindow_ms = subwindow_ms
        self._step_ms = step_ms

        prefix = (
            default_speaker_id[:-3]
            if default_speaker_id.endswith("-01") and len(default_speaker_id) > 3
            else "speaker"
        )
        self._extractor = extractor or AcousticSpectralEmbeddingExtractor(
            energy_threshold=energy_threshold,
        )
        self._registry = registry or OnlineSpeakerRegistry(speaker_prefix=prefix)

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
        """Detect active speech and attribute speaker label on CPU via online cosine clustering."""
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
        """Segment ``audio_slice`` into time-bounded speaker turns on CPU."""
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
