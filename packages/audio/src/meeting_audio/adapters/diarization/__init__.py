"""Speaker diarization and VAD adapters implementing SpeakerDiarizerPort."""

from meeting_audio.adapters.diarization.embedding_extractors import (
    AcousticSpectralEmbeddingExtractor,
    PretrainedSpeakerEmbeddingExtractor,
    extract_active_speech_samples,
)
from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.adapters.diarization.silero_vad_adapter import SileroVadDiarizer

__all__ = [
    "AcousticSpectralEmbeddingExtractor",
    "PretrainedSpeakerEmbeddingExtractor",
    "PyannoteDiarizer",
    "SileroVadDiarizer",
    "extract_active_speech_samples",
]
