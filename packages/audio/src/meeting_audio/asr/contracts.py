"""Data contracts for ASR inputs, raw outputs, and projected timeline results."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Mapping

import numpy as np

from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio


@dataclass(frozen=True, slots=True)
class WordResult:
    """Individual word or token result with crop-relative timestamps.

    Crucial Convention:
        `start_s` and `end_s` are relative timestamps measured from the start (0.0 s)
        of the crop waveform provided to the ASR backend. They are NOT measured from
        the speech start, and NOT measured from the audio stream absolute timeline.
    """

    text: str
    start_s: float | None = None
    end_s: float | None = None
    confidence: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.text, str):
            raise TypeError("text must be a string")

        has_start = self.start_s is not None
        has_end = self.end_s is not None
        if has_start != has_end:
            raise ValueError("start_s and end_s must both be provided or both be None")

        if has_start and has_end:
            for name, val in (("start_s", self.start_s), ("end_s", self.end_s)):
                if isinstance(val, bool) or not isinstance(val, (int, float, np.integer, np.floating)):
                    raise TypeError(f"{name} must be a real number")
                if not math.isfinite(float(val)):
                    raise ValueError(f"{name} must be finite")

            start = float(self.start_s)
            end = float(self.end_s)
            if start < 0.0:
                raise ValueError(f"start_s must be non-negative, got {start}")
            if start > end:
                raise ValueError(f"start_s ({start}) must be <= end_s ({end})")
            object.__setattr__(self, "start_s", start)
            object.__setattr__(self, "end_s", end)

        if self.confidence is not None:
            if isinstance(self.confidence, bool) or not isinstance(
                self.confidence, (int, float, np.integer, np.floating)
            ):
                raise TypeError("confidence must be a real number")
            conf = float(self.confidence)
            if not math.isfinite(conf) or conf < 0.0 or conf > 1.0:
                raise ValueError(f"confidence must be in [0.0, 1.0], got {conf}")
            object.__setattr__(self, "confidence", conf)


@dataclass(frozen=True, slots=True)
class ASRRequest:
    """Request object passed to an ASR backend containing audio slice and inference settings."""

    segment_audio: SpeechSegmentAudio
    language: str | None = None
    task: str = "transcribe"
    decoding_options: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.segment_audio is None:
            raise TypeError("segment_audio cannot be None")

        # Validate required SpeechSegmentAudio attributes
        for attr in ("waveform", "sample_rate", "segment_id", "crop_start_time_s", "crop_end_time_s"):
            if not hasattr(self.segment_audio, attr):
                raise AttributeError(f"segment_audio missing required attribute '{attr}'")

        if not isinstance(self.task, str) or not self.task.strip():
            raise ValueError("task must be a non-empty string")

        if self.language is not None:
            if not isinstance(self.language, str) or not self.language.strip():
                raise ValueError("language must be a non-empty string or None")

        if not isinstance(self.decoding_options, (dict, Mapping)):
            raise TypeError("decoding_options must be a mapping/dict")

        # Freeze decoding options mapping
        object.__setattr__(self, "decoding_options", dict(self.decoding_options))


@dataclass(frozen=True, slots=True)
class ASRResult:
    """Raw output directly produced by an ASR backend before timeline projection."""

    segment_id: int
    text: str
    words: tuple[WordResult, ...] | None = None
    language: str | None = None
    backend_name: str = ""

    def __post_init__(self) -> None:
        if isinstance(self.segment_id, bool) or not isinstance(self.segment_id, (int, np.integer)):
            raise TypeError("segment_id must be an integer")
        if self.segment_id < 0:
            raise ValueError("segment_id must be non-negative")

        if not isinstance(self.text, str):
            raise TypeError("text must be a string")

        if self.words is not None:
            if not isinstance(self.words, (tuple, list)):
                raise TypeError("words must be a sequence of WordResult or None")
            for w in self.words:
                if not isinstance(w, WordResult):
                    raise TypeError("each element in words must be a WordResult")
            object.__setattr__(self, "words", tuple(self.words))

        if self.language is not None and not isinstance(self.language, str):
            raise TypeError("language must be a string or None")

        if not isinstance(self.backend_name, str):
            raise TypeError("backend_name must be a string")

    @property
    def has_word_timestamps(self) -> bool:
        """True if word timestamps were produced by the backend."""
        return self.words is not None and len(self.words) > 0 and all(w.start_s is not None for w in self.words)


@dataclass(frozen=True, slots=True)
class ProjectedWordResult:
    """Word or token result projected onto the original session/stream absolute timeline."""

    text: str
    start_s: float | None = None
    end_s: float | None = None
    confidence: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.text, str):
            raise TypeError("text must be a string")

        has_start = self.start_s is not None
        has_end = self.end_s is not None
        if has_start != has_end:
            raise ValueError("start_s and end_s must both be provided or both be None")

        if has_start and has_end:
            start = float(self.start_s)
            end = float(self.end_s)
            if not math.isfinite(start) or not math.isfinite(end):
                raise ValueError("start_s and end_s must be finite")
            if start > end:
                raise ValueError(f"start_s ({start}) must be <= end_s ({end})")
            object.__setattr__(self, "start_s", start)
            object.__setattr__(self, "end_s", end)

        if self.confidence is not None:
            conf = float(self.confidence)
            if not math.isfinite(conf) or conf < 0.0 or conf > 1.0:
                raise ValueError(f"confidence must be in [0.0, 1.0], got {conf}")
            object.__setattr__(self, "confidence", conf)


@dataclass(frozen=True, slots=True)
class ProjectedASRResult:
    """Finalized ASR result with word and segment timestamps projected onto the session timeline."""

    segment_id: int
    text: str
    words: tuple[ProjectedWordResult, ...] | None
    crop_start_time_s: float
    crop_end_time_s: float
    language: str | None = None
    backend_name: str = ""
    speech_start_time_s: float | None = None
    speech_end_time_s: float | None = None

    def __post_init__(self) -> None:
        if isinstance(self.segment_id, bool) or not isinstance(self.segment_id, (int, np.integer)):
            raise TypeError("segment_id must be an integer")
        if self.segment_id < 0:
            raise ValueError("segment_id must be non-negative")

        if not isinstance(self.text, str):
            raise TypeError("text must be a string")

        if self.words is not None:
            if not isinstance(self.words, (tuple, list)):
                raise TypeError("words must be a sequence of ProjectedWordResult or None")
            for w in self.words:
                if not isinstance(w, ProjectedWordResult):
                    raise TypeError("each element in words must be a ProjectedWordResult")
            object.__setattr__(self, "words", tuple(self.words))

        crop_start = float(self.crop_start_time_s)
        crop_end = float(self.crop_end_time_s)
        if not math.isfinite(crop_start) or not math.isfinite(crop_end):
            raise ValueError("crop timestamps must be finite")
        if crop_start < 0.0 or crop_end <= crop_start:
            raise ValueError("crop interval must satisfy 0 <= crop_start_time_s < crop_end_time_s")

        object.__setattr__(self, "crop_start_time_s", crop_start)
        object.__setattr__(self, "crop_end_time_s", crop_end)

    @property
    def has_word_timestamps(self) -> bool:
        return self.words is not None and len(self.words) > 0 and all(w.start_s is not None for w in self.words)

    @property
    def duration_s(self) -> float:
        return self.crop_end_time_s - self.crop_start_time_s
