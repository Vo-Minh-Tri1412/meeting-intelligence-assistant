"""WordResult dataclass for token-level ASR output."""

from dataclasses import dataclass


@dataclass(frozen=True)
class WordResult:
    word: str
    start_ms: int
    end_ms: int
    confidence: float = 1.0

    def __post_init__(self) -> None:
        if not self.word or not self.word.strip():
            raise ValueError("word must not be blank")
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms must not precede start_ms")
        if not (0.0 <= self.confidence <= 1.0):
            raise ValueError("confidence must be between 0.0 and 1.0")
