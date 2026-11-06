"""
VAD/pipeline/__init__.py

Public package interface for VAD pipelines.
Exposes shared data contracts, concrete execution wrappers, and VADPipelineRouter factory.
"""
from __future__ import annotations

from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio, make_speech_segment_audio
from meeting_audio.vad.pipeline.contracts import (
    SUPPORTED_SAMPLE_RATES,
    PipelineMode,
    VADDiagnostics,
    VADResult,
    VADSegment,
    validate_sample_rate,
)
from meeting_audio.vad.pipeline.noncausal import VADNonCausalRunner, fuse_bidirectional_noise
from meeting_audio.vad.pipeline.offline import VADOfflineRunner
from meeting_audio.vad.pipeline.router import VADPipelineRouter
from meeting_audio.vad.pipeline.streaming import VADStreamingSession
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer

__all__ = [
    "PipelineMode",
    "SUPPORTED_SAMPLE_RATES",
    "validate_sample_rate",
    "VADSegment",
    "VADDiagnostics",
    "VADResult",
    "VADStreamingSession",
    "VADOfflineRunner",
    "VADNonCausalRunner",
    "VADPipelineRouter",
    "fuse_bidirectional_noise",
    "SpeechSegmentAudio",
    "make_speech_segment_audio",
    "StreamingAudioHandoffBuffer",
]
