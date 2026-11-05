"""ASR contracts, backend protocols, timeline projection, audio utilities, and backends."""

from meeting_audio.asr.audio_utils import (
    DEFAULT_OFFLINE_MIN_DURATION_S,
    EMPIRICALLY_PROBED_SHORT_INPUT_MODELS,
    MODEL_TARGET_SAMPLE_RATE,
    PreparedASRAudio,
    StatefulResampler8kTo16k,
    compute_min_samples,
    is_short_segment_audio,
    prepare_audio_for_asr,
    resample_waveform_to_16k,
    validate_segment_audio,
    validate_streaming_chunk_array,
    validate_waveform_array,
)
from meeting_audio.asr.backends.pho_whisper import (
    PhoWhisperConfig,
    PhoWhisperOfflineBackend,
    resolve_phowhisper_model_dir,
)
from meeting_audio.asr.backends.sherpa_offline import (
    ASRBackendClosedError,
    ASRBackendError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    BackendLicenseInfo,
    SherpaOfflineConfig,
    SherpaOfflineModelPaths,
    SherpaZipformerOfflineBackend,
    resolve_sherpa_offline_model_paths,
)
from meeting_audio.asr.backends.sherpa_streaming import (
    ASRStreamSessionStateError,
    SherpaZipformerStreamingBackend,
    SherpaZipformerStreamingSession,
    resolve_sherpa_streaming_model_paths,
)
from meeting_audio.asr.config import (
    CanonicalASRConfig,
    create_canonical_coordinator,
)
from meeting_audio.asr.contracts import (
    ASRRequest,
    ASRResult,
    ProjectedASRResult,
    ProjectedWordResult,
    WordResult,
)
from meeting_audio.asr.coordinator import (
    DualTrackASRCoordinator,
    TranscriptEvent,
    TranscriptEventType,
    UtteranceRecord,
    UtteranceState,
)
from meeting_audio.asr.fake_backend import FakeASRBackend
from meeting_audio.asr.projector import ASRResultProjector
from meeting_audio.asr.protocol import ASRBackendProtocol
from meeting_audio.asr.reconciliation import (
    InvalidCandidateError,
    MissingBaselineError,
    PromotionError,
    PromotionResult,
    ReconciliationDecision,
    ReconciliationEvaluation,
    StaleRevisionError,
    TranscriptRevision,
    UtteranceNotFoundError,
    evaluate_refinement_candidate,
    normalize_for_comparison,
)
from meeting_audio.asr.refinement import (
    AsyncRefinementScheduler,
    RefinementConfig,
    RefinementState,
    RefinementSubmissionStatus,
)
from meeting_audio.asr.service import ASRTranscriptionService
from meeting_audio.asr.streaming_contracts import (
    STREAMING_PROFILE_SPECS,
    StreamingArtifactMetadata,
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
    StreamingChunkProfileSpec,
    StreamingSessionState,
)
from meeting_audio.asr.streaming_protocol import (
    StreamingASRBackendProtocol,
    StreamingASRSessionProtocol,
)
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio, make_speech_segment_audio

__all__ = [
    "ASRBackendClosedError",
    "ASRBackendError",
    "ASRBackendInferenceError",
    "ASRBackendInitializationError",
    "ASRBackendProtocol",
    "ASRRequest",
    "ASRResult",
    "ASRResultProjector",
    "ASRStreamSessionStateError",
    "ASRTranscriptionService",
    "AsyncRefinementScheduler",
    "BackendLicenseInfo",
    "CanonicalASRConfig",
    "DEFAULT_OFFLINE_MIN_DURATION_S",
    "DualTrackASRCoordinator",
    "EMPIRICALLY_PROBED_SHORT_INPUT_MODELS",
    "FakeASRBackend",
    "InvalidCandidateError",
    "MODEL_TARGET_SAMPLE_RATE",
    "MissingBaselineError",
    "PhoWhisperConfig",
    "PhoWhisperOfflineBackend",
    "PreparedASRAudio",
    "ProjectedASRResult",
    "ProjectedWordResult",
    "PromotionError",
    "PromotionResult",
    "ReconciliationDecision",
    "ReconciliationEvaluation",
    "RefinementConfig",
    "RefinementState",
    "RefinementSubmissionStatus",
    "STREAMING_PROFILE_SPECS",
    "SherpaOfflineConfig",
    "SherpaOfflineModelPaths",
    "SherpaZipformerOfflineBackend",
    "SherpaZipformerStreamingBackend",
    "SherpaZipformerStreamingSession",
    "SpeechSegmentAudio",
    "StaleRevisionError",
    "StatefulResampler8kTo16k",
    "StreamingASRBackendProtocol",
    "StreamingASRConfig",
    "StreamingASRFinalResult",
    "StreamingASRPartialResult",
    "StreamingASRSessionProtocol",
    "StreamingArtifactMetadata",
    "StreamingChunkProfile",
    "StreamingChunkProfileSpec",
    "StreamingSessionState",
    "TranscriptEvent",
    "TranscriptEventType",
    "TranscriptRevision",
    "UtteranceNotFoundError",
    "UtteranceRecord",
    "UtteranceState",
    "WordResult",
    "compute_min_samples",
    "create_canonical_coordinator",
    "evaluate_refinement_candidate",
    "is_short_segment_audio",
    "make_speech_segment_audio",
    "normalize_for_comparison",
    "prepare_audio_for_asr",
    "resample_waveform_to_16k",
    "resolve_phowhisper_model_dir",
    "resolve_sherpa_offline_model_paths",
    "resolve_sherpa_streaming_model_paths",
    "validate_segment_audio",
    "validate_streaming_chunk_array",
    "validate_waveform_array",
]


