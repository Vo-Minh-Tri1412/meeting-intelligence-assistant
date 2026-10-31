"""CPU fallback SpeakerDiarizerPort adapter backed by Silero VAD / energy segmentation."""

from __future__ import annotations

import numpy as np

from meeting_audio.adapters.diarization.pyannote_adapter import DiarizerBackendCallable
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort


class SileroVadDiarizer(SpeakerDiarizerPort):
    """Lightweight CPU-friendly VAD/diarization adapter for non-GPU and CI environments."""

    def __init__(
        self,
        *,
        default_speaker_id: str = "speaker-01",
        energy_threshold: float = 0.02,
        backend: DiarizerBackendCallable | None = None,
    ) -> None:
        self.default_speaker_id = default_speaker_id
        self.energy_threshold = energy_threshold
        self._backend = backend

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        """Detect active speech and attribute speaker label on CPU."""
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

        confidence = min(1.0, max(0.55, rms / max(self.energy_threshold * 3.0, 1e-6)))
        return SpeakerResult(
            speaker_id=self.default_speaker_id,
            confidence=confidence,
        )
