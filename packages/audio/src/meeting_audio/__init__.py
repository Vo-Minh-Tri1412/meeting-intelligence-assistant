"""Audio capture, speech segmentation and ASR boundary contracts."""

from meeting_audio.application.segment_handoff import (
    FinalizedSpeechInterval,
    SegmentAudioHandoff,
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

__all__ = [
    "AudioBufferError",
    "AudioDataUnavailableError",
    "AudioWindowNotReadyError",
    "DEFAULT_POST_ROLL_S",
    "DEFAULT_PRE_ROLL_S",
    "FinalizedSpeechInterval",
    "SUPPORTED_SAMPLE_RATES",
    "SegmentAudioHandoff",
    "SpeechSegmentAudio",
    "WaveformBuffer",
    "make_speech_segment_audio",
]
