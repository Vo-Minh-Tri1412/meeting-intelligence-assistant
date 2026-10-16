"""SpeakerResult dataclass for diarization output."""

from dataclasses import dataclass


@dataclass(frozen=True)
class SpeakerResult:
    speaker_id: str | None
    confidence: float = 1.0

    def __post_init__(self) -> None:
        if self.speaker_id is not None and not self.speaker_id.strip():
            raise ValueError("speaker_id must not be blank if provided")
        if not (0.0 <= self.confidence <= 1.0):
            raise ValueError("confidence must be between 0.0 and 1.0")
