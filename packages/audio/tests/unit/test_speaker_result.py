"""Unit tests for SpeakerResult value object."""

import pytest

from meeting_audio.domain.speaker_result import SpeakerResult


class TestSpeakerResultCreation:
    """Tests for SpeakerResult construction and validation."""

    def test_create_with_speaker_id(self) -> None:
        result = SpeakerResult(speaker_id="speaker-01")
        assert result.speaker_id == "speaker-01"
        assert result.confidence == 1.0

    def test_create_with_none_speaker(self) -> None:
        result = SpeakerResult(speaker_id=None)
        assert result.speaker_id is None

    def test_custom_confidence(self) -> None:
        result = SpeakerResult(speaker_id="speaker-01", confidence=0.85)
        assert result.confidence == 0.85

    def test_reject_blank_speaker_id(self) -> None:
        with pytest.raises(ValueError, match="speaker_id must not be blank"):
            SpeakerResult(speaker_id="   ")

    def test_reject_empty_speaker_id(self) -> None:
        with pytest.raises(ValueError, match="speaker_id must not be blank"):
            SpeakerResult(speaker_id="")

    def test_reject_confidence_above_one(self) -> None:
        with pytest.raises(ValueError, match="confidence must be between 0.0 and 1.0"):
            SpeakerResult(speaker_id="speaker-01", confidence=1.5)

    def test_reject_negative_confidence(self) -> None:
        with pytest.raises(ValueError, match="confidence must be between 0.0 and 1.0"):
            SpeakerResult(speaker_id="speaker-01", confidence=-0.1)

    def test_boundary_confidence_zero(self) -> None:
        result = SpeakerResult(speaker_id="speaker-01", confidence=0.0)
        assert result.confidence == 0.0

    def test_boundary_confidence_one(self) -> None:
        result = SpeakerResult(speaker_id="speaker-01", confidence=1.0)
        assert result.confidence == 1.0

    def test_frozen_prevents_mutation(self) -> None:
        result = SpeakerResult(speaker_id="speaker-01")
        with pytest.raises(AttributeError):
            result.speaker_id = "speaker-02"  # type: ignore[misc]
