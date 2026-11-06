"""Constrained Online Incremental Centroid Clustering for streaming speaker diarization.

Implements online cosine-centroid tracking inspired by ``diart`` (Coria et al.,
IEEE ASRU 2021) and ``docs/W2-Concept/sections/audio_asr.tex`` (Sections 2.3 & 2.9):
- Matches incoming L2-normalized speaker embeddings against session speaker centroids
  via cosine similarity ``cos_sim(e, c_k) = (e . c_k) / (||e|| * ||c_k||)``
- Suppresses cross-window label permutation by maintaining persistent session IDs
  (``speaker-01``, ``speaker-02``, ..., per Project Decision 62)
- Rejects ambiguous/overlapping embeddings when top-1 and top-2 similarities are
  within ``overlap_margin`` (returning ``speaker_id=None``)
- Updates matched centroids via Exponential Moving Average (EMA) only on high-confidence
  matches (``similarity >= match_threshold``) to prevent centroid drift
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import (
    SpeakerEmbedding,
    compute_cosine_similarity,
)


@dataclass(frozen=True)
class SpeakerClusterSnapshot:
    """Read-only snapshot of a tracked speaker cluster in the current meeting session."""

    speaker_id: str
    centroid: np.ndarray
    observation_count: int
    total_speech_ms: int


class OnlineSpeakerRegistry:
    """Session-scoped incremental cosine-centroid tracker for online speaker diarization."""

    def __init__(
        self,
        *,
        match_threshold: float = 0.65,
        new_speaker_threshold: float = 0.55,
        overlap_margin: float = 0.08,
        ema_alpha: float = 0.25,
        min_speech_ms: int = 250,
        max_speakers: int = 8,
        speaker_prefix: str = "speaker",
    ) -> None:
        if not (0.0 < match_threshold <= 1.0):
            raise ValueError("match_threshold must be in (0.0, 1.0]")
        if not (0.0 < new_speaker_threshold <= match_threshold):
            raise ValueError("new_speaker_threshold must be in (0.0, match_threshold]")
        if not (0.0 <= overlap_margin < 1.0):
            raise ValueError("overlap_margin must be in [0.0, 1.0)")
        if not (0.0 < ema_alpha <= 1.0):
            raise ValueError("ema_alpha must be in (0.0, 1.0]")
        if min_speech_ms < 0:
            raise ValueError("min_speech_ms must be non-negative")
        if max_speakers < 1:
            raise ValueError("max_speakers must be at least 1")
        if not speaker_prefix or not speaker_prefix.strip():
            raise ValueError("speaker_prefix must not be blank")

        self.match_threshold = match_threshold
        self.new_speaker_threshold = new_speaker_threshold
        self.overlap_margin = overlap_margin
        self.ema_alpha = ema_alpha
        self.min_speech_ms = min_speech_ms
        self.max_speakers = max_speakers
        self.speaker_prefix = speaker_prefix.strip()

        self._centroids: dict[str, np.ndarray] = {}
        self._counts: dict[str, int] = {}
        self._speech_ms: dict[str, int] = {}
        self._dimension: int | None = None

    @classmethod
    def from_config(
        cls,
        config: PipelineConfig,
        *,
        speaker_prefix: str = "speaker",
    ) -> OnlineSpeakerRegistry:
        """Construct an OnlineSpeakerRegistry from a PipelineConfig instance."""
        return cls(
            match_threshold=config.diarization_match_threshold,
            new_speaker_threshold=config.diarization_new_speaker_threshold,
            overlap_margin=config.diarization_overlap_margin,
            ema_alpha=config.diarization_ema_alpha,
            min_speech_ms=config.diarization_min_speech_ms,
            max_speakers=config.max_speakers,
            speaker_prefix=speaker_prefix,
        )

    @property
    def num_speakers(self) -> int:
        """Number of currently registered speakers in this meeting session."""
        return len(self._centroids)

    @property
    def speaker_ids(self) -> list[str]:
        """Ordered list of registered speaker IDs."""
        return list(self._centroids.keys())

    def get_clusters(self) -> list[SpeakerClusterSnapshot]:
        """Return immutable snapshots of all registered speaker clusters."""
        snapshots: list[SpeakerClusterSnapshot] = []
        for spk_id, centroid in self._centroids.items():
            view = centroid.copy()
            view.setflags(write=False)
            snapshots.append(
                SpeakerClusterSnapshot(
                    speaker_id=spk_id,
                    centroid=view,
                    observation_count=self._counts[spk_id],
                    total_speech_ms=self._speech_ms[spk_id],
                )
            )
        return snapshots

    def reset(self) -> None:
        """Clear all tracked speaker centroids for a new meeting session."""
        self._centroids.clear()
        self._counts.clear()
        self._speech_ms.clear()
        self._dimension = None

    def score_all(self, embedding: SpeakerEmbedding) -> dict[str, float]:
        """Compute cosine similarity between ``embedding`` and every registered centroid."""
        if self._dimension is not None and embedding.dimension != self._dimension:
            raise ValueError(
                f"Embedding dimension {embedding.dimension} does not match registry dimension {self._dimension}"
            )
        return {
            spk_id: compute_cosine_similarity(embedding.vector, centroid)
            for spk_id, centroid in self._centroids.items()
        }

    def assign(
        self,
        embedding: SpeakerEmbedding | None,
        *,
        update_centroid: bool = True,
    ) -> SpeakerResult:
        """Match an embedding to an existing speaker, register a new speaker, or reject as uncertain.

        Returns ``SpeakerResult(speaker_id=None, confidence=0.0)`` when:
        - ``embedding`` is ``None``, shorter than ``min_speech_ms``, or has zero confidence
        - Two registered speakers have high similarity within ``overlap_margin`` (overlapping speech)
        - ``max_speakers`` is reached and the embedding does not match any registered speaker
        """
        if (embedding is None or embedding.speech_duration_ms < self.min_speech_ms
                or embedding.confidence <= 0.0):
            return SpeakerResult(speaker_id=None, confidence=0.0)

        if self._dimension is not None and embedding.dimension != self._dimension:
            raise ValueError(
                f"Embedding dimension {embedding.dimension} does not match registry dimension {self._dimension}"
            )

        if not self._centroids:
            first_id = self._register_new_speaker(embedding)
            return SpeakerResult(speaker_id=first_id, confidence=embedding.confidence)

        scores = self.score_all(embedding)
        ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
        best_id, best_sim = ranked[0]

        if len(ranked) >= 2:
            second_sim = ranked[1][1]
            if (
                best_sim >= self.new_speaker_threshold
                and second_sim >= self.new_speaker_threshold
                and (best_sim - second_sim) < self.overlap_margin
            ):
                return SpeakerResult(speaker_id=None, confidence=0.0)

        if best_sim >= self.match_threshold:
            if update_centroid:
                self._update_speaker_centroid(best_id, embedding)
            conf = max(0.0, min(1.0, float(best_sim) * embedding.confidence))
            return SpeakerResult(speaker_id=best_id, confidence=conf)

        if best_sim >= self.new_speaker_threshold:
            conf = max(0.0, min(1.0, float(best_sim) * embedding.confidence))
            return SpeakerResult(speaker_id=best_id, confidence=conf)

        if len(self._centroids) < self.max_speakers:
            new_id = self._register_new_speaker(embedding)
            return SpeakerResult(speaker_id=new_id, confidence=embedding.confidence)

        return SpeakerResult(speaker_id=None, confidence=0.0)

    def _register_new_speaker(self, embedding: SpeakerEmbedding) -> str:
        idx = len(self._centroids) + 1
        speaker_id = f"{self.speaker_prefix}-{idx:02d}"
        self._dimension = embedding.dimension
        self._centroids[speaker_id] = embedding.vector.astype(np.float64).copy()
        self._counts[speaker_id] = 1
        self._speech_ms[speaker_id] = embedding.speech_duration_ms
        return speaker_id

    def _update_speaker_centroid(self, speaker_id: str, embedding: SpeakerEmbedding) -> None:
        current = self._centroids[speaker_id]
        updated = (1.0 - self.ema_alpha) * current + self.ema_alpha * embedding.vector.astype(
            np.float64
        )
        norm = float(np.linalg.norm(updated))
        if norm > 1e-12:
            updated = updated / norm
        self._centroids[speaker_id] = updated
        self._counts[speaker_id] += 1
        self._speech_ms[speaker_id] += embedding.speech_duration_ms
