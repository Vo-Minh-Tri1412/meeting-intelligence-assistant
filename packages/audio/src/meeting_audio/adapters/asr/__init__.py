"""ASR adapters implementing SpeechRecognizerPort."""

from meeting_audio.adapters.asr.faster_whisper import FasterWhisperRecognizer
from meeting_audio.adapters.asr.whisper_cpp import WhisperCppRecognizer

__all__ = [
    "FasterWhisperRecognizer",
    "WhisperCppRecognizer",
]
