"""Explicit model-bound candidate registry, separate from production defaults."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

import numpy as np

from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


@dataclass(frozen=True)
class CandidateSpeakerPolicy:
    """LM development profile, NOT independently validated deployment settings."""

    match: float = 0.30
    novelty: float = 0.20
    margin: float = 0.08
    confirmation: float = 0.30
    update: float = 0.45
    min_quality: float = 0.65
    min_speech_ms: int = 1000
    supports: int = 2
    max_speakers: int = 8
    pending_ttl_ms: int = 15000
    ema_alpha: float = 0.15

    def __post_init__(self):
        if not (
            0 < self.novelty < self.match <= self.update <= 1
            and 0 < self.confirmation <= 1
            and 0 < self.margin < 1
            and 0 < self.min_quality <= 1
            and 0 < self.ema_alpha <= 1
        ):
            raise ValueError("invalid candidate decision thresholds")
        if (
            self.supports < 2
            or self.min_speech_ms < 1000
            or self.max_speakers < 1
            or self.pending_ttl_ms < 2000
        ):
            raise ValueError("invalid candidate enrollment bounds")


@dataclass
class _Cluster:
    centroid: np.ndarray
    anchor: np.ndarray
    count: int
    end_ms: int
    speaker_id: str | None = None


def _normalized(vector):
    return vector / np.linalg.norm(vector)


class CandidateSpeakerRegistry:
    """Reference-blind: only vectors, quality, full source support and model identity.

    Pending support never counts toward the public FSM's separate evidence gate.
    Confirmation and EMA only accept disjoint complete input supports. This
    reduces correlated updates, without claiming statistical independence/purity.
    """

    def __init__(self, model_identity: str, dimension: int, policy: CandidateSpeakerPolicy):
        if not model_identity or dimension < 2:
            raise ValueError("explicit model identity and dimension required")
        self._model_identity, self._dimension, self._policy = model_identity, dimension, policy
        self.reset()

    @property
    def model_identity(self):
        return self._model_identity

    @property
    def dimension(self):
        return self._dimension

    @property
    def policy(self):
        return self._policy

    def reset(self):
        self.clusters = []
        self._confirmed = 0
        self._last = None
        self._last_result = None
        self.last_diagnostic = {"event": "reset"}

    def observe(
        self, embedding: SpeakerEmbedding | None, start_ms: int, end_ms: int, *, model_identity: str
    ) -> SpeakerResult:
        if model_identity != self.model_identity:
            raise ValueError("model/config changed; create a new compatible registry/session")
        if (
            not isinstance(start_ms, int)
            or not isinstance(end_ms, int)
            or start_ms < 0
            or end_ms <= start_ms
        ):
            raise ValueError("invalid full source support")
        if embedding is not None and embedding.dimension != self.dimension:
            raise ValueError("embedding dimension mismatch")
        digest = (
            None
            if embedding is None
            else hashlib.sha256(
                embedding.vector.tobytes()
                + repr((embedding.confidence, embedding.speech_duration_ms)).encode()
            ).hexdigest()
        )
        record = (start_ms, end_ms, digest)
        if self._last == record:
            self.last_diagnostic = {"event": "duplicate_no_vote"}
            return self._last_result
        if self._last is not None and start_ms <= self._last[0]:
            raise ValueError("stale, conflicting or out-of-order speaker support")
        p = self.policy
        self.clusters = [
            c
            for c in self.clusters
            if c.speaker_id is not None or start_ms - c.end_ms <= p.pending_ttl_ms
        ]
        result = SpeakerResult(None, 0)
        event, updated = "insufficient", False
        scores = []
        if (
            embedding is not None
            and embedding.confidence > 0
            and embedding.speech_duration_ms >= p.min_speech_ms
            and end_ms - start_ms >= p.min_speech_ms
        ):
            vector = embedding.vector.astype(np.float64)
            scores = [float(vector @ c.centroid) for c in self.clusters]
            ranked = sorted(range(len(scores)), key=lambda i: scores[i], reverse=True)
            best = scores[ranked[0]] if ranked else -1
            second = scores[ranked[1]] if len(ranked) > 1 else -1
            cluster = self.clusters[ranked[0]] if ranked else None
            threshold = (
                p.match
                if cluster is not None and cluster.speaker_id is not None
                else p.confirmation
            )
            if cluster is not None and best >= threshold and best - second >= p.margin:
                if cluster.speaker_id is None:
                    event = (
                        "tentative_low_quality_no_vote"
                        if embedding.confidence < p.min_quality
                        else "tentative_overlap_no_vote"
                    )
                    if start_ms >= cluster.end_ms and embedding.confidence >= p.min_quality:
                        cluster.centroid = _normalized(cluster.count * cluster.centroid + vector)
                        cluster.count += 1
                        cluster.end_ms = end_ms
                        event = "tentative_support"
                        if cluster.count >= p.supports:
                            self._confirmed += 1
                            cluster.speaker_id = f"lm-speaker-{self._confirmed:02d}"
                            cluster.anchor = cluster.centroid.copy()
                            event = "confirmed"
                else:
                    event = "matched"
                    if (
                        start_ms >= cluster.end_ms
                        and embedding.confidence >= p.min_quality
                        and best >= p.update
                        and float(vector @ cluster.anchor) >= p.match
                    ):
                        cluster.centroid = _normalized(
                            (1 - p.ema_alpha) * cluster.centroid + p.ema_alpha * vector
                        )
                        cluster.count += 1
                        cluster.end_ms = end_ms
                        updated, event = True, "updated"
                if cluster.speaker_id is not None:
                    result = SpeakerResult(
                        cluster.speaker_id, float(max(0, best) * embedding.confidence)
                    )
            elif (
                best < p.novelty
                and len(self.clusters) < p.max_speakers
                and embedding.confidence >= p.min_quality
            ):
                self.clusters.append(_Cluster(vector.copy(), vector.copy(), 1, end_ms))
                event = "tentative_created"
            else:
                event = (
                    "low_quality_no_seed"
                    if best < p.novelty and embedding.confidence < p.min_quality
                    else "ambiguous"
                    if best >= p.novelty
                    else "capacity_unknown"
                )
        self._last, self._last_result = record, result
        self.last_diagnostic = dict(
            event=event,
            updated=updated,
            similarities=scores,
            confirmed=self._confirmed,
            pending=sum(c.speaker_id is None for c in self.clusters),
            source_support_ms=[start_ms, end_ms],
            model_identity=self.model_identity,
        )
        return result
