"""meeting-audio package: Layer 1 real-time audio streaming and reconciliation."""

from meeting_audio.application import (
    BufferUnderrunError,
    ReconciliationFSM,
    RingBuffer,
    SegmentSnapshot,
    SlidingWindowSlicer,
    StreamingPipeline,
    to_transcript_segment,
)
from meeting_audio.domain import (
    AudioSlice,
    PipelineConfig,
    SegmentState,
    SpeakerResult,
    WordResult,
)
from meeting_audio.ports import (
    AudioSourcePort,
    SpeakerDiarizerPort,
    SpeechRecognizerPort,
)

__all__ = [
    "AudioSlice",
    "AudioSourcePort",
    "BufferUnderrunError",
    "PipelineConfig",
    "ReconciliationFSM",
    "RingBuffer",
    "SegmentSnapshot",
    "SegmentState",
    "SlidingWindowSlicer",
    "SpeakerDiarizerPort",
    "SpeakerResult",
    "SpeechRecognizerPort",
    "StreamingPipeline",
    "WordResult",
    "to_transcript_segment",
]
