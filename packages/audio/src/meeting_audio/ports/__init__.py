"""Port interfaces for the hexagonal audio pipeline architecture.

Exports abstract base classes that concrete adapters must implement.
"""

from meeting_audio.ports.audio_source import AudioSourcePort
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speaker_embedding import SpeakerEmbeddingExtractorPort
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort

__all__ = [
    "AudioSourcePort",
    "SpeakerDiarizerPort",
    "SpeakerEmbeddingExtractorPort",
    "SpeechRecognizerPort",
]
