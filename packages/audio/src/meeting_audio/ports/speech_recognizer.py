"""Abstract port for speech recognition (ASR) in the hexagonal architecture.

Concrete adapters (e.g., Faster-Whisper, Vosk) implement this interface,
allowing the application core to remain decoupled from any specific ASR engine.
"""

from abc import ABC, abstractmethod

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.word_result import WordResult


class SpeechRecognizerPort(ABC):
    """Async interface that every ASR adapter must satisfy."""

    @abstractmethod
    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        """Transcribe an audio window into token-level word results.

        Parameters
        ----------
        audio_slice : AudioSlice
            A fixed-duration audio window produced by the SlidingWindowSlicer.

        Returns
        -------
        list[WordResult]
            Zero or more word-level results with timestamps and confidence scores.
        """
