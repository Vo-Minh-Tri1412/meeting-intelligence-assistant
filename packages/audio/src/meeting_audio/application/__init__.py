"""Application services for the audio streaming pipeline and VAD-to-ASR handoff."""

from meeting_audio.application.reconciliation_fsm import (
    ReconciliationFSM,
    SegmentSnapshot,
)
from meeting_audio.application.ring_buffer import BufferUnderrunError, RingBuffer
from meeting_audio.application.segment_handoff import (
    FinalizedSpeechInterval,
    SegmentAudioHandoff,
)
from meeting_audio.application.sliding_window import SlidingWindowSlicer
from meeting_audio.application.streaming_pipeline import StreamingPipeline
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.application.vad_handoff_bridge import (
    RingBufferVADCoordinator,
    VADIngestPort,
    speech_segment_to_audio_slice,
)

__all__ = [
    "BufferUnderrunError",
    "FinalizedSpeechInterval",
    "ReconciliationFSM",
    "RingBuffer",
    "RingBufferVADCoordinator",
    "SegmentAudioHandoff",
    "SegmentSnapshot",
    "SlidingWindowSlicer",
    "StreamingPipeline",
    "VADIngestPort",
    "speech_segment_to_audio_slice",
    "to_transcript_segment",
]
