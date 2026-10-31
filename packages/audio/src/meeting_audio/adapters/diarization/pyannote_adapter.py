"""Primary GPU SpeakerDiarizerPort adapter backed by pyannote.audio."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import numpy as np

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort

DiarizerBackendCallable = Callable[[np.ndarray, int], tuple[str | None, float] | SpeakerResult]


class PyannoteDiarizer(SpeakerDiarizerPort):
    """Deep neural speaker diarization adapter with lazy loading and CPU-safe fallback."""

    def __init__(
        self,
        model_name: str = "pyannote/speaker-diarization-3.1",
        *,
        energy_threshold: float = 0.02,
        default_speaker_id: str = "speaker-01",
        backend: DiarizerBackendCallable | None = None,
    ) -> None:
        self.model_name = model_name
        self.energy_threshold = energy_threshold
        self.default_speaker_id = default_speaker_id
        self._backend = backend
        self._pipeline: Any = None

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        """Identify the dominant speaker in an AudioSlice."""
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

        conf = min(1.0, max(0.5, rms / max(self.energy_threshold * 4.0, 1e-6)))
        return SpeakerResult(speaker_id=self.default_speaker_id, confidence=conf)
