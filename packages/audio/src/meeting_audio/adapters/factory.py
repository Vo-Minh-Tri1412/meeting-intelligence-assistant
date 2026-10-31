"""Dynamic Hardware Decoupling adapter factory (Section 2.8 & Project Decision 14).

Inspects CUDA availability and VRAM capacity to select between GPU-accelerated
adapters (Faster-Whisper + pyannote.audio) and CPU fallbacks (whisper.cpp + Silero VAD).
"""

from __future__ import annotations

from dataclasses import dataclass

from meeting_audio.adapters.asr.faster_whisper import FasterWhisperRecognizer
from meeting_audio.adapters.asr.whisper_cpp import WhisperCppRecognizer
from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.adapters.diarization.silero_vad_adapter import SileroVadDiarizer
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort


@dataclass(frozen=True, slots=True)
class HardwareCapabilities:
    """Detected hardware accelerator capabilities."""

    cuda_available: bool
    vram_mb: float
    device_name: str = "cpu"


def detect_hardware_capabilities() -> HardwareCapabilities:
    """Safely detect CUDA availability and total VRAM without requiring torch to be installed."""
    try:
        import torch  # type: ignore[import-not-found]

        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            vram_mb = float(props.total_memory) / (1024.0 * 1024.0)
            return HardwareCapabilities(
                cuda_available=True,
                vram_mb=vram_mb,
                device_name=str(props.name),
            )
    except Exception:
        pass
    return HardwareCapabilities(cuda_available=False, vram_mb=0.0, device_name="cpu")


def create_speech_recognizer(
    *,
    capabilities: HardwareCapabilities | None = None,
    min_vram_mb: float = 4_096.0,
) -> SpeechRecognizerPort:
    """Select FasterWhisperRecognizer on capable CUDA GPUs, else WhisperCppRecognizer."""
    caps = capabilities or detect_hardware_capabilities()
    if caps.cuda_available and caps.vram_mb >= min_vram_mb:
        return FasterWhisperRecognizer()
    return WhisperCppRecognizer()


def create_speaker_diarizer(
    *,
    capabilities: HardwareCapabilities | None = None,
    min_vram_mb: float = 4_096.0,
) -> SpeakerDiarizerPort:
    """Select PyannoteDiarizer on capable CUDA GPUs, else SileroVadDiarizer."""
    caps = capabilities or detect_hardware_capabilities()
    if caps.cuda_available and caps.vram_mb >= min_vram_mb:
        return PyannoteDiarizer()
    return SileroVadDiarizer()


def create_audio_adapters(
    *,
    capabilities: HardwareCapabilities | None = None,
    min_vram_mb: float = 4_096.0,
) -> tuple[SpeechRecognizerPort, SpeakerDiarizerPort]:
    """Create matched (SpeechRecognizerPort, SpeakerDiarizerPort) adapters for current hardware."""
    caps = capabilities or detect_hardware_capabilities()
    return (
        create_speech_recognizer(capabilities=caps, min_vram_mb=min_vram_mb),
        create_speaker_diarizer(capabilities=caps, min_vram_mb=min_vram_mb),
    )
