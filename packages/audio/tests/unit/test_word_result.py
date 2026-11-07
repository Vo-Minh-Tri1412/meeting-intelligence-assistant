"""Unit tests for WordResult value object."""

import pytest

from meeting_audio.domain.word_result import WordResult


class TestWordResultCreation:
    """Tests for WordResult construction and validation."""

    def test_create_valid_word_result(self) -> None:
        result = WordResult(word="hello", start_ms=0, end_ms=500)
        assert result.word == "hello"
        assert result.start_ms == 0
        assert result.end_ms == 500
        assert result.confidence == 1.0

    def test_custom_confidence(self) -> None:
        result = WordResult(word="world", start_ms=500, end_ms=1000, confidence=0.9)
        assert result.confidence == 0.9

    def test_reject_blank_word(self) -> None:
        with pytest.raises(ValueError, match="word must not be blank"):
            WordResult(word="   ", start_ms=0, end_ms=100)

    def test_reject_empty_word(self) -> None:
        with pytest.raises(ValueError, match="word must not be blank"):
            WordResult(word="", start_ms=0, end_ms=100)

    def test_reject_end_before_start(self) -> None:
        with pytest.raises(ValueError, match="end_ms must not precede start_ms"):
            WordResult(word="hello", start_ms=500, end_ms=100)

    def test_reject_confidence_above_one(self) -> None:
        with pytest.raises(ValueError, match="confidence must be between 0.0 and 1.0"):
            WordResult(word="hello", start_ms=0, end_ms=100, confidence=1.1)

    def test_reject_negative_confidence(self) -> None:
        with pytest.raises(ValueError, match="confidence must be between 0.0 and 1.0"):
            WordResult(word="hello", start_ms=0, end_ms=100, confidence=-0.5)

    def test_allow_zero_duration_word(self) -> None:
        result = WordResult(word="click", start_ms=100, end_ms=100)
        assert result.start_ms == result.end_ms

    def test_frozen_prevents_mutation(self) -> None:
        result = WordResult(word="hello", start_ms=0, end_ms=100)
        with pytest.raises(AttributeError):
            result.word = "world"  # type: ignore[misc]
