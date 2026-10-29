"""Stable audio contract passed from VAD segmentation to an ASR backend."""

from __future__ import annotations

import math
from dataclasses import dataclass
from numbers import Integral

import numpy as np
from numpy.typing import NDArray

Float32Waveform = NDArray[np.float32]
SUPPORTED_SAMPLE_RATES = frozenset({8_000, 16_000})
DEFAULT_PRE_ROLL_S = 0.080
DEFAULT_POST_ROLL_S = 0.080


def _finite_non_negative(name: str, value: float) -> float:
    value = float(value)
    if not math.isfinite(value) or value < 0.0:
        raise ValueError(f"{name} must be finite and non-negative")
    return value


def _validate_sample_rate(sample_rate: int) -> int:
    if (
        isinstance(sample_rate, bool)
        or not isinstance(sample_rate, Integral)
        or sample_rate not in SUPPORTED_SAMPLE_RATES
    ):
        raise ValueError("sample_rate must be either integer 8000 or 16000 Hz")
    return int(sample_rate)


def _validate_waveform_view(waveform: NDArray[np.generic] | object) -> Float32Waveform:
    """Validate without copying, for functions that will immediately slice the input."""
    samples = np.asarray(waveform)
    if samples.ndim != 1:
        raise ValueError("waveform must be a 1-D mono array")
    if samples.dtype != np.dtype(np.float32):
        raise TypeError("waveform dtype must be float32")
    if not np.isfinite(samples).all():
        raise ValueError("waveform must not contain NaN or Inf")
    if samples.size and (float(samples.min()) < -1.0 or float(samples.max()) > 1.0):
        raise ValueError("waveform amplitude must stay within [-1, 1]")
    return samples


def _validated_waveform(waveform: NDArray[np.generic] | object) -> Float32Waveform:
    """Validate and take ownership of a contiguous float32 waveform copy."""
    samples = _validate_waveform_view(waveform)
    return np.ascontiguousarray(samples, dtype=np.float32).copy()


@dataclass(frozen=True, slots=True, eq=False)
class SpeechSegmentAudio:
    """One ASR crop plus the original VAD interval and its absolute time mapping.

    The speech timestamps are the VAD interval [start, end). Crop timestamps describe
    the padded waveform. ASR-relative timestamps must be projected using crop_start_time_s
    plus the relative timestamp, not by adding the VAD speech start.
    """

    waveform: Float32Waveform
    sample_rate: int
    speech_start_time_s: float
    speech_end_time_s: float
    crop_start_time_s: float
    crop_end_time_s: float

    def __post_init__(self) -> None:
        samples = _validated_waveform(self.waveform)
        sample_rate = _validate_sample_rate(self.sample_rate)
        start = float(self.speech_start_time_s)
        end = float(self.speech_end_time_s)
        crop_start = float(self.crop_start_time_s)
        crop_end = float(self.crop_end_time_s)
        if not all(math.isfinite(x) for x in (start, end, crop_start, crop_end)):
            raise ValueError("speech and crop timestamps must be finite")
        if start < 0.0 or end <= start:
            raise ValueError("speech interval must satisfy 0 <= start < end")
        if crop_start < 0.0 or crop_end <= crop_start:
            raise ValueError("crop interval must satisfy 0 <= start < end")
        if crop_start > start or crop_end < end:
            raise ValueError("crop interval must contain the VAD speech interval")
        expected_samples = (crop_end - crop_start) * sample_rate
        if not math.isclose(expected_samples, samples.size, rel_tol=0.0, abs_tol=1e-6):
            raise ValueError("crop timestamps do not match waveform length and sample rate")
        object.__setattr__(self, "waveform", samples)
        object.__setattr__(self, "sample_rate", sample_rate)
        object.__setattr__(self, "speech_start_time_s", start)
        object.__setattr__(self, "speech_end_time_s", end)
        object.__setattr__(self, "crop_start_time_s", crop_start)
        object.__setattr__(self, "crop_end_time_s", crop_end)

    @property
    def speech_interval_s(self) -> tuple[float, float]:
        """Return the original VAD interval as a half-open interval [start, end)."""
        return self.speech_start_time_s, self.speech_end_time_s

    @property
    def duration_s(self) -> float:
        """Duration of the waveform crop, including available pre/post-roll."""
        return self.waveform.size / self.sample_rate

    def project_timestamp(self, relative_time_s: float) -> float:
        """Project an ASR crop-relative timestamp onto the source audio timeline."""
        relative = float(relative_time_s)
        if not math.isfinite(relative) or relative < 0.0:
            raise ValueError("relative_time_s must be finite and non-negative")
        if relative > self.duration_s:
            raise ValueError("relative_time_s exceeds the ASR crop duration")
        return self.crop_start_time_s + relative


def make_speech_segment_audio(
    waveform: NDArray[np.generic] | object,
    sample_rate: int,
    start_time_s: float,
    end_time_s: float,
    *,
    pre_roll_s: float = DEFAULT_PRE_ROLL_S,
    post_roll_s: float = DEFAULT_POST_ROLL_S,
) -> SpeechSegmentAudio:
    """Create a padded ASR crop from a complete waveform whose timeline starts at 0.

    Only padding is clipped at true waveform boundaries. The VAD speech interval itself
    must fit inside the waveform. The start is rounded outward with floor and the exclusive
    end with ceil, so non-sample-aligned timestamps cannot lose edge samples.
    """
    sample_rate = _validate_sample_rate(sample_rate)
    samples = _validate_waveform_view(waveform)
    start = float(start_time_s)
    end = float(end_time_s)
    pre_roll = _finite_non_negative("pre_roll_s", pre_roll_s)
    post_roll = _finite_non_negative("post_roll_s", post_roll_s)
    if not math.isfinite(start) or not math.isfinite(end):
        raise ValueError("segment timestamps must be finite")
    if start < 0.0 or end <= start:
        raise ValueError("segment must satisfy 0 <= start_time_s < end_time_s")
    waveform_duration = samples.size / sample_rate
    if start >= waveform_duration or end > waveform_duration:
        raise ValueError("segment interval exceeds waveform boundaries")

    # Outward rounding preserves the half-open VAD interval at sample boundaries.
    segment_start_sample = int(math.floor(start * sample_rate))
    segment_end_sample = int(math.ceil(end * sample_rate))
    if segment_end_sample <= segment_start_sample:
        raise ValueError("segment interval is shorter than one sample")
    if segment_end_sample > samples.size:
        raise ValueError("segment interval exceeds waveform boundaries")

    pre_samples = int(round(pre_roll * sample_rate))
    post_samples = int(round(post_roll * sample_rate))
    crop_start_sample = max(0, segment_start_sample - pre_samples)
    crop_end_sample = min(samples.size, segment_end_sample + post_samples)
    if crop_end_sample <= crop_start_sample:
        raise ValueError("padded crop is empty")

    crop = samples[crop_start_sample:crop_end_sample]
    return SpeechSegmentAudio(
        waveform=crop,
        sample_rate=sample_rate,
        speech_start_time_s=start,
        speech_end_time_s=end,
        crop_start_time_s=crop_start_sample / sample_rate,
        crop_end_time_s=crop_end_sample / sample_rate,
    )
