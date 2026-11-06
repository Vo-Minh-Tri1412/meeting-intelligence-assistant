"""Domain models for speaker embeddings and time-bounded speaker turns.

Implements the mathematical speaker representation from
``docs/W2-Concept/sections/audio_asr.tex`` (Sections 2.3 and 2.9):
- Speaker activity intervals ``[t_j^spk, t_j^spk']`` with speaker embeddings ``e_j in R^D``
- Cosine similarity ``cos_sim(u, v) = (u . v) / (||u|| * ||v||)``
- Uncertainty preservation (`speaker_id = None`) on short or overlapping speech
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from meeting_audio.domain.speaker_result import SpeakerResult


def compute_cosine_similarity(u: np.ndarray, v: np.ndarray) -> float:
    """Compute cosine similarity cos_sim(u, v) = (u . v) / (||u|| * ||v||).

    Parameters
    ----------
    u, v : np.ndarray
        1-D numeric vectors of identical dimension.

    Returns
    -------
    float
        Cosine similarity clamped to [-1.0, 1.0].
    """
    u_arr = np.asarray(u, dtype=np.float64)
    v_arr = np.asarray(v, dtype=np.float64)
    if u_arr.ndim != 1 or v_arr.ndim != 1:
        raise ValueError("Cosine similarity requires 1-D vectors")
    if u_arr.size != v_arr.size or u_arr.size == 0:
        raise ValueError("Cosine similarity requires non-empty vectors of equal dimension")
    if not (np.all(np.isfinite(u_arr)) and np.all(np.isfinite(v_arr))):
        raise ValueError("Cosine similarity vectors must contain finite values")

    norm_u = float(np.linalg.norm(u_arr))
    norm_v = float(np.linalg.norm(v_arr))
    if norm_u <= 1e-12 or norm_v <= 1e-12:
        raise ValueError("Cosine similarity is undefined for zero-norm vectors")

    sim = float(np.dot(u_arr, v_arr) / (norm_u * norm_v))
    return max(-1.0, min(1.0, sim))


@dataclass(frozen=True)
class SpeakerEmbedding:
    """Immutable L2-normalized speaker embedding vector e in R^D."""

    vector: np.ndarray
    speech_duration_ms: int = 0
    confidence: float = 1.0

    def __post_init__(self) -> None:
        arr = np.asarray(self.vector, dtype=np.float32)
        if arr.ndim != 1:
            raise ValueError(f"SpeakerEmbedding vector must be 1-D, got {arr.ndim}-D")
        if arr.size < 2:
            raise ValueError("SpeakerEmbedding vector must have dimension >= 2")
        if not np.all(np.isfinite(arr)):
            raise ValueError("SpeakerEmbedding vector must contain finite values")

        norm = float(np.linalg.norm(arr.astype(np.float64)))
        if norm <= 1e-12:
            raise ValueError("SpeakerEmbedding vector must have non-zero L2 norm")

        normalized = np.ascontiguousarray((arr.astype(np.float64) / norm).astype(np.float32))
        normalized.setflags(write=False)
        object.__setattr__(self, "vector", normalized)

        if self.speech_duration_ms < 0:
            raise ValueError("speech_duration_ms must be non-negative")
        if not (0.0 <= self.confidence <= 1.0):
            raise ValueError("confidence must be between 0.0 and 1.0")

    @property
    def dimension(self) -> int:
        """Dimensionality D of the embedding vector."""
        return int(self.vector.size)

    def cosine_similarity(self, other: SpeakerEmbedding | np.ndarray) -> float:
        """Compute cosine similarity against another SpeakerEmbedding or raw 1-D vector."""
        other_vec = other.vector if isinstance(other, SpeakerEmbedding) else other
        return compute_cosine_similarity(self.vector, other_vec)


@dataclass(frozen=True)
class SpeakerTurn:
    """Time-bounded speaker activity interval [start_ms, end_ms] on the timeline."""

    start_ms: int
    end_ms: int
    speaker_id: str | None
    confidence: float = 1.0
    is_overlap: bool = False

    def __post_init__(self) -> None:
        if self.start_ms < 0:
            raise ValueError("start_ms must be non-negative")
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms must be >= start_ms")
        if self.speaker_id is not None and not self.speaker_id.strip():
            raise ValueError("speaker_id must not be blank if provided")
        if not (0.0 <= self.confidence <= 1.0):
            raise ValueError("confidence must be between 0.0 and 1.0")

    @property
    def duration_ms(self) -> int:
        """Duration of the speaker turn in milliseconds."""
        return self.end_ms - self.start_ms

    def overlap_ms(self, start_ms: int, end_ms: int) -> int:
        """Return temporal overlap in milliseconds with [start_ms, end_ms]."""
        if end_ms <= start_ms:
            return 0
        return max(0, min(self.end_ms, end_ms) - max(self.start_ms, start_ms))

    def to_speaker_result(self) -> SpeakerResult:
        """Convert this turn's attribution into a SpeakerResult."""
        return SpeakerResult(speaker_id=self.speaker_id, confidence=self.confidence)
