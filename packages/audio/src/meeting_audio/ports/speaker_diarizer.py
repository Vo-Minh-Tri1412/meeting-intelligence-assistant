"""Abstract port for speaker diarization in the hexagonal architecture.

Concrete adapters (e.g., pyannote.audio, ECAPA-TDNN) implement this interface,
allowing the application core to remain decoupled from any specific diarization engine.
"""

from abc import ABC, abstractmethod

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn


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

    async def diarize_turns(self, audio_slice: AudioSlice) -> list[SpeakerTurn]:
        """Segment an audio window into time-bounded speaker turns.

        Default implementation wraps ``diarize(audio_slice)`` as a single turn
        spanning ``[audio_slice.start_ms, audio_slice.end_ms]``.
        """
        result = await self.diarize(audio_slice)
        if result.speaker_id is None and result.confidence == 0.0:
            return []
        return [
            SpeakerTurn(
                start_ms=audio_slice.start_ms,
                end_ms=audio_slice.end_ms,
                speaker_id=result.speaker_id,
                confidence=result.confidence,
            )
        ]

    def reset_session(self) -> None:
        """Reset session-scoped speaker state (no-op by default for stateless mocks)."""
        return None
