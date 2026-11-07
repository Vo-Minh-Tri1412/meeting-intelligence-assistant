"""Application seam invoked when VAD emits a finalized speech interval."""

from __future__ import annotations

import math
from dataclasses import dataclass

from meeting_audio.domain.speech_segment import (
    DEFAULT_POST_ROLL_S,
    DEFAULT_PRE_ROLL_S,
    SpeechSegmentAudio,
)
from meeting_audio.domain.waveform_buffer import WaveformBuffer


@dataclass(frozen=True, slots=True)
class FinalizedSpeechInterval:
    """VAD's final half-open interval in seconds from the original stream origin."""

    start_time_s: float
    end_time_s: float

    def __post_init__(self) -> None:
        start = float(self.start_time_s)
        end = float(self.end_time_s)
        if not math.isfinite(start) or not math.isfinite(end):
            raise ValueError("segment timestamps must be finite")
        if start < 0.0 or end <= start:
            raise ValueError("segment must satisfy 0 <= start_time_s < end_time_s")
        object.__setattr__(self, "start_time_s", start)
        object.__setattr__(self, "end_time_s", end)


class SegmentAudioHandoff:
    """Turn finalized VAD intervals into self-contained ASR audio inputs."""

    def __init__(
        self,
        waveform_buffer: WaveformBuffer,
        *,
        pre_roll_s: float = DEFAULT_PRE_ROLL_S,
        post_roll_s: float = DEFAULT_POST_ROLL_S,
    ) -> None:
        self._waveform_buffer = waveform_buffer
        self._pre_roll_s = float(pre_roll_s)
        self._post_roll_s = float(post_roll_s)
        for name, value in (("pre_roll_s", self._pre_roll_s), ("post_roll_s", self._post_roll_s)):
            if not math.isfinite(value) or value < 0.0:
                raise ValueError(f"{name} must be finite and non-negative")

    def on_vad_finalized(self, interval: FinalizedSpeechInterval) -> SpeechSegmentAudio:
        """Build ASR input only after speech and context audio are available."""
        if not isinstance(interval, FinalizedSpeechInterval):
            raise TypeError("interval must be a FinalizedSpeechInterval")
        return self._waveform_buffer.make_speech_segment_audio(
            interval.start_time_s,
            interval.end_time_s,
            pre_roll_s=self._pre_roll_s,
            post_roll_s=self._post_roll_s,
        )
