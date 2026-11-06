"""Unit tests for Day 1 Speaker Diarization domain models, ports, and PipelineConfig."""

from __future__ import annotations

import numpy as np
import pytest

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_turn import (
    SpeakerEmbedding,
    SpeakerTurn,
    compute_cosine_similarity,
)
from meeting_audio.ports.speaker_embedding import SpeakerEmbeddingExtractorPort


class _DummyEmbeddingExtractor(SpeakerEmbeddingExtractorPort):
    def extract(self, audio_slice: AudioSlice) -> SpeakerEmbedding | None:
        if audio_slice.duration_ms < 250:
            return None
        return SpeakerEmbedding(
            vector=np.array([1.0, 2.0, 2.0], dtype=np.float32),
            speech_duration_ms=audio_slice.duration_ms,
            confidence=0.9,
        )


def test_speaker_embedding_normalizes_and_freezes_vector() -> None:
    raw = np.array([3.0, 4.0, 0.0], dtype=np.float32)
    emb = SpeakerEmbedding(vector=raw, speech_duration_ms=500, confidence=0.85)

    assert emb.dimension == 3
    assert np.isclose(np.linalg.norm(emb.vector), 1.0, atol=1e-6)
    assert np.allclose(emb.vector, np.array([0.6, 0.8, 0.0], dtype=np.float32), atol=1e-6)
    assert not emb.vector.flags.writeable

    with pytest.raises(ValueError, match="read-only"):
        emb.vector[0] = 99.0


@pytest.mark.parametrize(
    ("vec", "speech_ms", "conf", "err_match"),
    [
        (np.array([[1.0, 2.0]], dtype=np.float32), 300, 0.9, "1-D"),
        (np.array([1.0], dtype=np.float32), 300, 0.9, "dimension >= 2"),
        (np.array([0.0, 0.0, 0.0], dtype=np.float32), 300, 0.9, "non-zero L2 norm"),
        (np.array([1.0, np.nan], dtype=np.float32), 300, 0.9, "finite"),
        (np.array([1.0, 2.0], dtype=np.float32), -1, 0.9, "speech_duration_ms"),
        (np.array([1.0, 2.0], dtype=np.float32), 300, 1.2, "confidence"),
    ],
)
def test_speaker_embedding_validation(
    vec: np.ndarray, speech_ms: int, conf: float, err_match: str
) -> None:
    with pytest.raises(ValueError, match=err_match):
        SpeakerEmbedding(vector=vec, speech_duration_ms=speech_ms, confidence=conf)


def test_cosine_similarity_identities_and_validation() -> None:
    e1 = SpeakerEmbedding(vector=np.array([1.0, 0.0, 0.0], dtype=np.float32))
    e2 = SpeakerEmbedding(vector=np.array([2.0, 0.0, 0.0], dtype=np.float32))
    e_ortho = SpeakerEmbedding(vector=np.array([0.0, 5.0, 0.0], dtype=np.float32))
    e_opp = SpeakerEmbedding(vector=np.array([-3.0, 0.0, 0.0], dtype=np.float32))

    assert np.isclose(e1.cosine_similarity(e2), 1.0, atol=1e-6)
    assert np.isclose(e1.cosine_similarity(e_ortho), 0.0, atol=1e-6)
    assert np.isclose(e1.cosine_similarity(e_opp), -1.0, atol=1e-6)
    assert np.isclose(e1.cosine_similarity(np.array([1.0, 1.0, 0.0])), np.sqrt(0.5), atol=1e-6)

    with pytest.raises(ValueError, match="equal dimension"):
        compute_cosine_similarity(np.array([1.0, 0.0]), np.array([1.0, 0.0, 0.0]))
    with pytest.raises(ValueError, match="zero-norm"):
        compute_cosine_similarity(np.array([1.0, 0.0]), np.array([0.0, 0.0]))


def test_speaker_turn_overlap_and_conversion() -> None:
    turn = SpeakerTurn(
        start_ms=500,
        end_ms=2000,
        speaker_id="speaker-01",
        confidence=0.92,
        is_overlap=False,
    )
    assert turn.duration_ms == 1500
    assert turn.overlap_ms(0, 500) == 0
    assert turn.overlap_ms(250, 1000) == 500
    assert turn.overlap_ms(700, 1200) == 500
    assert turn.overlap_ms(1500, 2500) == 500
    assert turn.overlap_ms(2000, 3000) == 0

    res = turn.to_speaker_result()
    assert res.speaker_id == "speaker-01"
    assert res.confidence == pytest.approx(0.92)


def test_speaker_turn_uncertainty_and_validation() -> None:
    uncertain = SpeakerTurn(start_ms=100, end_ms=400, speaker_id=None, confidence=0.0, is_overlap=True)
    assert uncertain.speaker_id is None
    assert uncertain.is_overlap is True

    with pytest.raises(ValueError, match="start_ms"):
        SpeakerTurn(start_ms=-10, end_ms=100, speaker_id="speaker-01")
    with pytest.raises(ValueError, match="end_ms"):
        SpeakerTurn(start_ms=200, end_ms=100, speaker_id="speaker-01")
    with pytest.raises(ValueError, match="blank"):
        SpeakerTurn(start_ms=0, end_ms=100, speaker_id="   ")


def test_speaker_embedding_extractor_port_contract() -> None:
    extractor = _DummyEmbeddingExtractor()
    short_slice = AudioSlice(
        samples=np.zeros(1600, dtype=np.float32),
        sample_rate=16000,
        start_ms=0,
        end_ms=100,
    )
    assert extractor.extract(short_slice) is None

    valid_slice = AudioSlice(
        samples=np.ones(8000, dtype=np.float32) * 0.1,
        sample_rate=16000,
        start_ms=0,
        end_ms=500,
    )
    emb = extractor.extract(valid_slice)
    assert emb is not None
    assert emb.speech_duration_ms == 500


def test_pipeline_config_diarization_parameters() -> None:
    cfg = PipelineConfig()
    assert cfg.diarization_match_threshold == pytest.approx(0.65)
    assert cfg.diarization_new_speaker_threshold == pytest.approx(0.55)
    assert cfg.diarization_overlap_margin == pytest.approx(0.08)
    assert cfg.diarization_ema_alpha == pytest.approx(0.25)
    assert cfg.diarization_min_speech_ms == 250
    assert cfg.max_speakers == 8

    with pytest.raises(ValueError, match="diarization_new_speaker_threshold"):
        PipelineConfig(diarization_match_threshold=0.60, diarization_new_speaker_threshold=0.75)
    with pytest.raises(ValueError, match="diarization_overlap_margin"):
        PipelineConfig(diarization_overlap_margin=-0.01)
    with pytest.raises(ValueError, match="max_speakers"):
        PipelineConfig(max_speakers=0)
