"""Abstract port for speaker diarization in the hexagonal architecture.

Concrete adapters (e.g., pyannote.audio, ECAPA-TDNN) implement this interface,
allowing the application core to remain decoupled from any specific diarization engine.
"""

from abc import ABC, abstractmethod

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult


class SpeakerDiarizerPort(ABC):
    """Async interface that every diarization adapter must satisfy."""

    @abstractmethod
    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        """Identify the dominant speaker in an audio window.

        Parameters
        ----------
        audio_slice : AudioSlice
            A fixed-duration audio window produced by the SlidingWindowSlicer.

        Returns
        -------
        SpeakerResult
            Speaker identification with confidence score.
        """
