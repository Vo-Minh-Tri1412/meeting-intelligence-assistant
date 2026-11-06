"""Unit tests for AudioSlice value object."""

import numpy as np
import pytest

from meeting_audio.domain.audio_slice import AudioSlice


class TestAudioSliceCreation:
    """Tests for AudioSlice construction and validation."""

    def test_create_valid_audio_slice(self) -> None:
        samples = np.zeros(16000, dtype=np.float32)
        audio_slice = AudioSlice(
            samples=samples, sample_rate=16000, start_ms=0, end_ms=1000
        )
        assert audio_slice.sample_rate == 16000
        assert audio_slice.start_ms == 0
        assert audio_slice.end_ms == 1000

    def test_frozen_prevents_mutation(self) -> None:
        samples = np.zeros(100, dtype=np.float32)
        audio_slice = AudioSlice(
            samples=samples, sample_rate=16000, start_ms=0, end_ms=100
        )
        with pytest.raises(AttributeError):
            audio_slice.sample_rate = 8000  # type: ignore[misc]

    def test_reject_zero_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            AudioSlice(
                samples=np.zeros(100, dtype=np.float32),
                sample_rate=0,
                start_ms=0,
                end_ms=100,
            )

    def test_reject_negative_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            AudioSlice(
                samples=np.zeros(100, dtype=np.float32),
                sample_rate=-1,
                start_ms=0,
                end_ms=100,
            )

    def test_reject_end_before_start(self) -> None:
        with pytest.raises(ValueError, match="end_ms must not precede start_ms"):
            AudioSlice(
                samples=np.zeros(100, dtype=np.float32),
                sample_rate=16000,
                start_ms=500,
                end_ms=100,
            )

    def test_allow_zero_duration(self) -> None:
        """A zero-duration slice (start == end) is valid — represents an instantaneous marker."""
        audio_slice = AudioSlice(
            samples=np.zeros(0, dtype=np.float32),
            sample_rate=16000,
            start_ms=100,
            end_ms=100,
        )
        assert audio_slice.duration_ms == 0


class TestAudioSliceProperties:
    """Tests for computed properties."""

    def test_num_samples(self) -> None:
        samples = np.zeros(320, dtype=np.float32)
        audio_slice = AudioSlice(
            samples=samples, sample_rate=16000, start_ms=0, end_ms=20
        )
        assert audio_slice.num_samples == 320

    def test_duration_ms(self) -> None:
        audio_slice = AudioSlice(
            samples=np.zeros(100, dtype=np.float32),
            sample_rate=16000,
            start_ms=1000,
            end_ms=3500,
        )
        assert audio_slice.duration_ms == 2500

    def test_duration_s(self) -> None:
        audio_slice = AudioSlice(
            samples=np.zeros(100, dtype=np.float32),
            sample_rate=16000,
            start_ms=0,
            end_ms=2000,
        )
        assert audio_slice.duration_s == pytest.approx(2.0)
