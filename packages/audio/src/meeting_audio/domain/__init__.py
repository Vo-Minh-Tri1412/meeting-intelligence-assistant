"""Domain models for the audio streaming pipeline and VAD-to-ASR handoff."""

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.segment_state import SegmentState
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import (
    SpeakerEmbedding,
    SpeakerTurn,
    compute_cosine_similarity,
)
from meeting_audio.domain.speech_segment import (
    DEFAULT_POST_ROLL_S,
    DEFAULT_PRE_ROLL_S,
    SUPPORTED_SAMPLE_RATES,
    SpeechSegmentAudio,
    make_speech_segment_audio,
)
from meeting_audio.domain.waveform_buffer import (
    AudioBufferError,
    AudioDataUnavailableError,
    AudioWindowNotReadyError,
    WaveformBuffer,
)
from meeting_audio.domain.word_result import WordResult

__all__ = [
    "AudioBufferError",
    "AudioDataUnavailableError",
    "AudioSlice",
    "AudioWindowNotReadyError",
    "DEFAULT_POST_ROLL_S",
    "DEFAULT_PRE_ROLL_S",
    "PipelineConfig",
    "SUPPORTED_SAMPLE_RATES",
    "SegmentState",
    "SpeakerEmbedding",
    "SpeakerResult",
    "SpeakerTurn",
    "SpeechSegmentAudio",
    "WaveformBuffer",
    "WordResult",
    "compute_cosine_similarity",
    "make_speech_segment_audio",
]
