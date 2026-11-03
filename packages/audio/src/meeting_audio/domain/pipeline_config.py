"""Configuration parameters for the real-time audio pipeline."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PipelineConfig:
    sample_rate: int = 16000
    window_duration_s: float = 2.0
    stride_s: float = 1.5
    stability_threshold: int = 3
    ring_buffer_duration_s: float = 30.0
    diarization_match_threshold: float = 0.65
    diarization_new_speaker_threshold: float = 0.55
    diarization_overlap_margin: float = 0.08
    diarization_ema_alpha: float = 0.25
    diarization_min_speech_ms: int = 250
    max_speakers: int = 8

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
        if not (0.0 < self.diarization_match_threshold <= 1.0):
            raise ValueError("diarization_match_threshold must be in (0.0, 1.0]")
        if not (0.0 < self.diarization_new_speaker_threshold <= self.diarization_match_threshold):
            raise ValueError(
                "diarization_new_speaker_threshold must be in (0.0, diarization_match_threshold]"
            )
        if not (0.0 <= self.diarization_overlap_margin < 1.0):
            raise ValueError("diarization_overlap_margin must be in [0.0, 1.0)")
        if not (0.0 < self.diarization_ema_alpha <= 1.0):
            raise ValueError("diarization_ema_alpha must be in (0.0, 1.0]")
        if self.diarization_min_speech_ms < 0:
            raise ValueError("diarization_min_speech_ms must be non-negative")
        if self.max_speakers < 1:
            raise ValueError("max_speakers must be at least 1")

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
