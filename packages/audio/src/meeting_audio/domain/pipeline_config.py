"""Configuration parameters for the real-time audio pipeline."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PipelineConfig:
    sample_rate: int = 16000
    window_duration_s: float = 2.0
    stride_s: float = 1.5
    stability_threshold: int = 3
    ring_buffer_duration_s: float = 30.0

    def __post_init__(self) -> None:
        if self.sample_rate <= 0:
            raise ValueError("sample_rate must be strictly positive")
        if self.window_duration_s <= self.stride_s:
            raise ValueError("window_duration_s must be strictly greater than stride_s")
        if self.stride_s <= 0:
            raise ValueError("stride_s must be strictly positive")
        if self.stability_threshold < 1:
            raise ValueError("stability_threshold must be at least 1")
        if self.ring_buffer_duration_s <= self.window_duration_s:
            raise ValueError("ring_buffer_duration_s must be greater than window_duration_s")

    @property
    def overlap_s(self) -> float:
        return self.window_duration_s - self.stride_s

    @property
    def window_samples(self) -> int:
        return int(self.window_duration_s * self.sample_rate)

    @property
    def stride_samples(self) -> int:
        return int(self.stride_s * self.sample_rate)

    @property
    def overlap_samples(self) -> int:
        return self.window_samples - self.stride_samples

    @property
    def ring_buffer_samples(self) -> int:
        return int(self.ring_buffer_duration_s * self.sample_rate)
