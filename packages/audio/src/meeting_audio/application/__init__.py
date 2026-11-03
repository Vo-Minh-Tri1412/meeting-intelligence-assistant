"""Application services for the audio streaming pipeline, VAD-to-ASR handoff, and benchmarking."""

from meeting_audio.application.benchmark import (
    CandidateBenchmarkMetrics,
    compute_der,
    compute_optimal_speaker_mapping,
    compute_pareto_objective,
    compute_rtf,
    compute_wer,
    select_pareto_optimal_model,
)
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
from meeting_audio.application.speaker_registry import (
    OnlineSpeakerRegistry,
    SpeakerClusterSnapshot,
)
from meeting_audio.application.streaming_pipeline import StreamingPipeline
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.application.vad_handoff_bridge import (
    ProjectedWordProtocol,
    RingBufferVADCoordinator,
    VADIngestPort,
    diarize_speech_segment,
    diarize_speech_segment_words,
    projected_words_to_word_results,
    speech_segment_to_audio_slice,
)
from meeting_audio.application.word_speaker_aligner import (
    AttributedWord,
    assign_speakers_to_words,
    group_words_by_speaker,
)

__all__ = [
    "AttributedWord",
    "BufferUnderrunError",
    "CandidateBenchmarkMetrics",
    "FinalizedSpeechInterval",
    "OnlineSpeakerRegistry",
    "ProjectedWordProtocol",
    "ReconciliationFSM",
    "RingBuffer",
    "RingBufferVADCoordinator",
    "SegmentAudioHandoff",
    "SegmentSnapshot",
    "SlidingWindowSlicer",
    "SpeakerClusterSnapshot",
    "StreamingPipeline",
    "VADIngestPort",
    "assign_speakers_to_words",
    "compute_der",
    "compute_optimal_speaker_mapping",
    "compute_pareto_objective",
    "compute_rtf",
    "compute_wer",
    "diarize_speech_segment",
    "diarize_speech_segment_words",
    "group_words_by_speaker",
    "projected_words_to_word_results",
    "select_pareto_optimal_model",
    "speech_segment_to_audio_slice",
    "to_transcript_segment",
]
