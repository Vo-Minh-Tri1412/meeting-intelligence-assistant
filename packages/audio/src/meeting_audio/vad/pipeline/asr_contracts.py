"""Contracts at the VAD -> ASR audio boundary.

This module does not run ASR and does not modify the VAD engine.  It turns a
finalized :class:`VADSegment` plus the original normalized waveform into the
exact audio slice that an ASR backend receives.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from meeting_audio.vad.pipeline.contracts import VADSegment, validate_sample_rate


def _validate_padding_ms(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float, np.integer, np.floating)):
        raise TypeError(f"{name} must be a non-negative real number in milliseconds.")
    value_f = float(value)
    if not np.isfinite(value_f) or value_f < 0.0:
        raise ValueError(f"{name} must be a finite non-negative value, got {value_f}.")
    return value_f


def _as_normalized_float32(waveform: object) -> np.ndarray:
    if waveform is None:
        raise TypeError("waveform cannot be None.")
    array = np.asarray(waveform)
    if array.ndim != 1:
        raise ValueError(f"waveform must be a 1-D mono array, got shape {array.shape}.")
    if not np.issubdtype(array.dtype, np.floating):
        raise TypeError("waveform must contain normalized floating-point samples.")
    result = np.ascontiguousarray(array, dtype=np.float32)
    if result.size and not np.isfinite(result).all():
        raise ValueError("waveform contains NaN or Inf.")
    if result.size and (float(result.min()) < -1.0 or float(result.max()) > 1.0):
        raise ValueError("waveform samples must be normalized to [-1.0, 1.0].")
    return result


@dataclass(frozen=True)
class SpeechSegmentAudio:
    """Audio slice handed from VAD to meeting_audio.asr.

    ``segment`` is the VAD speech interval.  ``waveform`` includes optional
    pre/post-roll and is indexed on the original session timeline by the crop
    sample bounds.  ASR-relative timestamps must be projected with
    ``crop_start_time_s + relative_time_s``.
    """

    segment_id: int
    segment: VADSegment
    crop_start_sample: int
    crop_end_sample: int
    crop_start_time_s: float
    crop_end_time_s: float
    sample_rate: int
    waveform: np.ndarray
    is_last: bool = False

    def __post_init__(self) -> None:
        if isinstance(self.segment_id, bool) or not isinstance(self.segment_id, (int, np.integer)):
            raise TypeError("segment_id must be an integer.")
        if self.segment_id < 0:
            raise ValueError("segment_id must be >= 0.")
        if not isinstance(self.segment, VADSegment):
            raise TypeError("segment must be a VADSegment.")

        sr = validate_sample_rate(self.sample_rate)
        object.__setattr__(self, "sample_rate", sr)

        for name in ("crop_start_sample", "crop_end_sample"):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, (int, np.integer)):
                raise TypeError(f"{name} must be an integer.")
            if value < 0:
                raise ValueError(f"{name} must be >= 0.")

        start_sample = int(round(self.segment.start_time_s * sr))
        end_sample = int(round(self.segment.end_time_s * sr))
        if not (self.crop_start_sample <= start_sample < end_sample <= self.crop_end_sample):
            raise ValueError("crop bounds must contain the VAD segment on the sample timeline.")
        if self.crop_end_sample <= self.crop_start_sample:
            raise ValueError("crop_end_sample must be greater than crop_start_sample.")

        start_time = float(self.crop_start_sample / sr)
        end_time = float(self.crop_end_sample / sr)
        if not np.isclose(self.crop_start_time_s, start_time, rtol=0.0, atol=1e-12):
            raise ValueError("crop_start_time_s must equal crop_start_sample / sample_rate.")
        if not np.isclose(self.crop_end_time_s, end_time, rtol=0.0, atol=1e-12):
            raise ValueError("crop_end_time_s must equal crop_end_sample / sample_rate.")

        audio = _as_normalized_float32(self.waveform)
        expected = self.crop_end_sample - self.crop_start_sample
        if len(audio) != expected:
            raise ValueError(f"waveform length must be {expected}, got {len(audio)}.")
        object.__setattr__(self, "waveform", audio)
        object.__setattr__(self, "crop_start_time_s", start_time)
        object.__setattr__(self, "crop_end_time_s", end_time)

    @property
    def duration_s(self) -> float:
        return self.crop_end_time_s - self.crop_start_time_s

    @property
    def speech_start_time_s(self) -> float:
        return self.segment.start_time_s

    @property
    def speech_end_time_s(self) -> float:
        return self.segment.end_time_s

    def absolute_time(self, relative_time_s: float) -> float:
        """Map an ASR-relative timestamp to the original session timeline."""
        value = float(relative_time_s)
        if not np.isfinite(value) or value < 0.0 or value > self.duration_s:
            raise ValueError("relative_time_s must lie within the cropped ASR waveform.")
        return self.crop_start_time_s + value

    def project_timestamp(self, relative_time_s: float) -> float:
        """Project an ASR crop-relative timestamp onto the original session timeline."""
        return self.absolute_time(relative_time_s)


def make_speech_segment_audio(
    waveform: object,
    sample_rate: int,
    segment: VADSegment,
    segment_id: int,
    *,
    pre_roll_ms: float = 80.0,
    post_roll_ms: float = 80.0,
    is_last: bool = False,
) -> SpeechSegmentAudio:
    """Crop a normalized session waveform for one finalized VAD segment.

    Padding is clipped only at the real waveform boundaries.  The returned
    crop start, rather than ``segment.start_time_s``, is the ASR timestamp
    origin.
    """
    sr = validate_sample_rate(sample_rate)
    audio = _as_normalized_float32(waveform)
    if not isinstance(segment, VADSegment):
        raise TypeError("segment must be a VADSegment.")

    pre_ms = _validate_padding_ms(pre_roll_ms, "pre_roll_ms")
    post_ms = _validate_padding_ms(post_roll_ms, "post_roll_ms")
    start_sample = int(round(segment.start_time_s * sr))
    end_sample = int(round(segment.end_time_s * sr))
    if end_sample > len(audio):
        raise ValueError("segment end exceeds the waveform duration.")

    pre_samples = int(round(pre_ms * 1e-3 * sr))
    post_samples = int(round(post_ms * 1e-3 * sr))
    crop_start = max(0, start_sample - pre_samples)
    crop_end = min(len(audio), end_sample + post_samples)
    return SpeechSegmentAudio(
        segment_id=segment_id,
        segment=segment,
        crop_start_sample=crop_start,
        crop_end_sample=crop_end,
        crop_start_time_s=crop_start / sr,
        crop_end_time_s=crop_end / sr,
        sample_rate=sr,
        waveform=audio[crop_start:crop_end],
        is_last=is_last,
    )
