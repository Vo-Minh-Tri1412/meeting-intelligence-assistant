"""Immutable AudioSlice value object."""

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class AudioSlice:
    samples: np.ndarray
    sample_rate: int
    start_ms: int
    end_ms: int

    def __post_init__(self) -> None:
        if self.sample_rate <= 0:
            raise ValueError("sample_rate must be strictly positive")
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms must not precede start_ms")

    @property
    def num_samples(self) -> int:
        return len(self.samples)

    @property
    def duration_ms(self) -> int:
        return self.end_ms - self.start_ms

    @property
    def duration_s(self) -> float:
        return (self.end_ms - self.start_ms) / 1000.0
