"""Unit tests for Day 2 OnlineSpeakerRegistry (Incremental Cosine-Centroid Clustering)."""

from __future__ import annotations

import numpy as np
import pytest

from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


def _emb(vec: list[float] | np.ndarray, duration_ms: int = 1000, conf: float = 0.95) -> SpeakerEmbedding:
    return SpeakerEmbedding(
        vector=np.asarray(vec, dtype=np.float32),
        speech_duration_ms=duration_ms,
        confidence=conf,
    )


def test_registry_rejects_none_or_short_speech() -> None:
    registry = OnlineSpeakerRegistry(min_speech_ms=250)
    assert registry.assign(None).speaker_id is None
    assert registry.assign(_emb([1.0, 0.0, 0.0], duration_ms=200)).speaker_id is None
    assert registry.num_speakers == 0


def test_registry_tracks_multiple_speakers_without_permutation() -> None:
    registry = OnlineSpeakerRegistry(
        match_threshold=0.70,
        new_speaker_threshold=0.55,
        overlap_margin=0.08,
        ema_alpha=0.25,
    )

    spk1_a = _emb([1.0, 0.05, 0.0, 0.0], duration_ms=1000)
    spk2_a = _emb([0.0, 1.0, 0.05, 0.0], duration_ms=1200)
    spk3_a = _emb([0.0, 0.0, 1.0, 0.05], duration_ms=900)

    r1 = registry.assign(spk1_a)
    r2 = registry.assign(spk2_a)
    r3 = registry.assign(spk3_a)

    assert r1.speaker_id == "speaker-01"
    assert r2.speaker_id == "speaker-02"
    assert r3.speaker_id == "speaker-03"
    assert registry.num_speakers == 3

    # Alternating speaker turns across 30 windows preserve exact session IDs
    for idx in range(30):
        jitter = 0.02 * ((idx % 3) - 1)
        assert registry.assign(_emb([1.0, jitter, 0.0, 0.0])).speaker_id == "speaker-01"
        assert registry.assign(_emb([0.0, 1.0, jitter, 0.0])).speaker_id == "speaker-02"
        assert registry.assign(_emb([0.0, 0.0, 1.0, jitter])).speaker_id == "speaker-03"

    clusters = {c.speaker_id: c for c in registry.get_clusters()}
    assert clusters["speaker-01"].observation_count == 31
    assert clusters["speaker-02"].observation_count == 31
    assert clusters["speaker-03"].observation_count == 31
    assert clusters["speaker-01"].total_speech_ms == 31_000


def test_registry_rejects_overlapping_speech_within_margin() -> None:
    registry = OnlineSpeakerRegistry(
        match_threshold=0.65,
        new_speaker_threshold=0.55,
        overlap_margin=0.08,
    )
    registry.assign(_emb([1.0, 0.0, 0.0, 0.0]))
    registry.assign(_emb([0.0, 1.0, 0.0, 0.0]))

    # Equal mixture of speaker-01 and speaker-02 -> cos_sim = 0.7071 for both -> margin = 0.0 < 0.08
    overlap_emb = _emb([1.0, 1.0, 0.0, 0.0])
    res = registry.assign(overlap_emb)
    assert res.speaker_id is None
    assert res.confidence == 0.0
    assert registry.num_speakers == 2


def test_registry_intermediate_zone_assigns_without_centroid_drift() -> None:
    registry = OnlineSpeakerRegistry(
        match_threshold=0.80,
        new_speaker_threshold=0.55,
        overlap_margin=0.08,
        ema_alpha=0.5,
    )
    registry.assign(_emb([1.0, 0.0, 0.0]))
    before_centroid = registry.get_clusters()[0].centroid.copy()

    # Cosine similarity with [1, 0, 0] is 0.6 / sqrt(0.36 + 0.64) = 0.60 in [0.55, 0.80)
    noisy_emb = _emb([0.6, 0.8, 0.0])
    res = registry.assign(noisy_emb)
    assert res.speaker_id == "speaker-01"

    after_centroid = registry.get_clusters()[0].centroid
    assert np.allclose(before_centroid, after_centroid, atol=1e-6)
    assert registry.get_clusters()[0].observation_count == 1


def test_registry_enforces_max_speakers_cap_and_reset() -> None:
    cfg = PipelineConfig(max_speakers=2)
    registry = OnlineSpeakerRegistry.from_config(cfg)

    assert registry.assign(_emb([1.0, 0.0, 0.0])).speaker_id == "speaker-01"
    assert registry.assign(_emb([0.0, 1.0, 0.0])).speaker_id == "speaker-02"

    # Third orthogonal speaker when max_speakers=2 returns None (uncertain)
    third = registry.assign(_emb([0.0, 0.0, 1.0]))
    assert third.speaker_id is None
    assert registry.num_speakers == 2

    # Dimension mismatch raises ValueError
    with pytest.raises(ValueError, match="dimension"):
        registry.assign(_emb([1.0, 0.0, 0.0, 0.0]))

    registry.reset()
    assert registry.num_speakers == 0
    assert registry.speaker_ids == []
