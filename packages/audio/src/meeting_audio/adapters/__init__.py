"""Concrete adapters and hardware-decoupled factory for the meeting-audio package."""

from meeting_audio.adapters.asr import FasterWhisperRecognizer, WhisperCppRecognizer
from meeting_audio.adapters.audio_input import (
    PcmStreamAudioSource,
    WavFileAudioSource,
)
from meeting_audio.adapters.diarization import PyannoteDiarizer, SileroVadDiarizer
from meeting_audio.adapters.factory import (
    HardwareCapabilities,
    create_audio_adapters,
    create_speaker_diarizer,
    create_speech_recognizer,
    detect_hardware_capabilities,
)

__all__ = [
    "FasterWhisperRecognizer",
    "HardwareCapabilities",
    "PcmStreamAudioSource",
    "PyannoteDiarizer",
    "SileroVadDiarizer",
    "WavFileAudioSource",
    "WhisperCppRecognizer",
    "create_audio_adapters",
    "create_speaker_diarizer",
    "create_speech_recognizer",
    "detect_hardware_capabilities",
]
