"""Unit tests for PipelineConfig value object."""

import pytest

from meeting_audio.domain.pipeline_config import PipelineConfig


class TestPipelineConfigDefaults:
    """Tests for default configuration values."""

    def test_default_values(self) -> None:
        config = PipelineConfig()
        assert config.sample_rate == 16000
        assert config.window_duration_s == 2.0
        assert config.stride_s == 1.5
        assert config.stability_threshold == 3
        assert config.ring_buffer_duration_s == 30.0

    def test_custom_values(self) -> None:
        config = PipelineConfig(
            sample_rate=8000,
            window_duration_s=3.0,
            stride_s=2.0,
            stability_threshold=5,
            ring_buffer_duration_s=60.0,
        )
        assert config.sample_rate == 8000
        assert config.window_duration_s == 3.0


class TestPipelineConfigValidation:
    """Tests for validation constraints."""

    def test_reject_zero_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            PipelineConfig(sample_rate=0)

    def test_reject_negative_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            PipelineConfig(sample_rate=-16000)

    def test_reject_window_equal_to_stride(self) -> None:
        with pytest.raises(
            ValueError, match="window_duration_s must be strictly greater than stride_s"
        ):
            PipelineConfig(window_duration_s=1.5, stride_s=1.5)

    def test_reject_window_less_than_stride(self) -> None:
        with pytest.raises(
            ValueError, match="window_duration_s must be strictly greater than stride_s"
        ):
            PipelineConfig(window_duration_s=1.0, stride_s=1.5)

    def test_reject_zero_stride(self) -> None:
        with pytest.raises(ValueError, match="stride_s must be strictly positive"):
            PipelineConfig(stride_s=0.0)

    def test_reject_zero_stability_threshold(self) -> None:
        with pytest.raises(ValueError, match="stability_threshold must be at least 1"):
            PipelineConfig(stability_threshold=0)

    def test_reject_ring_buffer_equal_to_window(self) -> None:
        with pytest.raises(
            ValueError, match="ring_buffer_duration_s must be greater than window_duration_s"
        ):
            PipelineConfig(ring_buffer_duration_s=2.0, window_duration_s=2.0)

    def test_reject_ring_buffer_less_than_window(self) -> None:
        with pytest.raises(
            ValueError, match="ring_buffer_duration_s must be greater than window_duration_s"
        ):
            PipelineConfig(ring_buffer_duration_s=1.0, window_duration_s=2.0)


class TestPipelineConfigProperties:
    """Tests for computed properties."""

    def test_overlap_s(self) -> None:
        config = PipelineConfig(window_duration_s=2.0, stride_s=1.5)
        assert config.overlap_s == pytest.approx(0.5)

    def test_window_samples(self) -> None:
        config = PipelineConfig(sample_rate=16000, window_duration_s=2.0)
        assert config.window_samples == 32000

    def test_stride_samples(self) -> None:
        config = PipelineConfig(sample_rate=16000, stride_s=1.5)
        assert config.stride_samples == 24000

    def test_overlap_samples(self) -> None:
        config = PipelineConfig(sample_rate=16000, window_duration_s=2.0, stride_s=1.5)
        assert config.overlap_samples == 8000

    def test_ring_buffer_samples(self) -> None:
        config = PipelineConfig(sample_rate=16000, ring_buffer_duration_s=30.0)
        assert config.ring_buffer_samples == 480000

    def test_frozen_prevents_mutation(self) -> None:
        config = PipelineConfig()
        with pytest.raises(AttributeError):
            config.sample_rate = 8000  # type: ignore[misc]
