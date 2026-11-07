"""Abstract port for extracting L2-normalized speaker embeddings from audio slices."""

from __future__ import annotations

from abc import ABC, abstractmethod

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


class SpeakerEmbeddingExtractorPort(ABC):
    """Port interface for speaker embedding extraction (e.g., WeSpeaker, ECAPA-TDNN, Spectral)."""

    @abstractmethod
    def extract(self, audio_slice: AudioSlice) -> SpeakerEmbedding | None:
        """Extract an L2-normalized speaker embedding from active speech in ``audio_slice``.

        Parameters
        ----------
        audio_slice : AudioSlice
            Audio window or segment to analyze.

        Returns
        -------
        SpeakerEmbedding | None
            Normalized embedding vector if sufficient active speech is present,
            otherwise ``None`` to preserve uncertainty on silence or ultra-short clips.
        """
