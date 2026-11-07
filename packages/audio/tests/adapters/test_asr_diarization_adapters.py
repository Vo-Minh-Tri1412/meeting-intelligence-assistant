from __future__ import annotations

import numpy as np
import pytest

from meeting_audio import (
    AudioSlice,
    FasterWhisperRecognizer,
    HardwareCapabilities,
    PyannoteDiarizer,
    SileroVadDiarizer,
    SpeakerDiarizerPort,
    SpeechRecognizerPort,
    WhisperCppRecognizer,
    create_audio_adapters,
    detect_hardware_capabilities,
)


def _make_slice(*, amplitude: float = 0.0, duration_ms: int = 2_000) -> AudioSlice:
    n_samples = int(16_000 * duration_ms / 1_000)
    samples = np.full(n_samples, amplitude, dtype=np.float32)
    return AudioSlice(samples=samples, sample_rate=16_000, start_ms=0, end_ms=duration_ms)


@pytest.mark.asyncio
async def test_faster_whisper_and_whisper_cpp_implement_port_and_map_backend_tokens() -> None:
    raw_tokens = [
        {"word": " xin ", "start": 0.10, "end": 0.45, "probability": 0.92},
        {"word": "chào", "start": 0.45, "end": 0.90, "probability": 0.88},
    ]
    fw = FasterWhisperRecognizer(model_name="small", backend=lambda _samples, _sr: raw_tokens)
    wcpp = WhisperCppRecognizer(model_name="base-q5_1", backend=lambda _samples, _sr: raw_tokens)

    assert isinstance(fw, SpeechRecognizerPort)
    assert isinstance(wcpp, SpeechRecognizerPort)

    audio = _make_slice(amplitude=0.2)
    fw_words = await fw.transcribe(audio)
    wcpp_words = await wcpp.transcribe(audio)

    assert len(fw_words) == 2
    assert fw_words[0].word == "xin"
    assert fw_words[0].start_ms == 100
    assert fw_words[0].end_ms == 450
    assert fw_words[0].confidence == pytest.approx(0.92)
    assert wcpp_words == fw_words


@pytest.mark.asyncio
async def test_asr_adapters_return_empty_on_silent_slice_without_external_gpu_packages() -> None:
    fw = FasterWhisperRecognizer()
    wcpp = WhisperCppRecognizer()
    silent = _make_slice(amplitude=0.0)

    assert await fw.transcribe(silent) == []
    assert await wcpp.transcribe(silent) == []


@pytest.mark.asyncio
async def test_pyannote_and_silero_vad_diarizers_handle_silence_and_active_speech() -> None:
    pyannote = PyannoteDiarizer(
        backend=lambda _samples, _sr: ("speaker-02", 0.91),
    )
    silero = SileroVadDiarizer(default_speaker_id="speaker-01", energy_threshold=0.05)

    assert isinstance(pyannote, SpeakerDiarizerPort)
    assert isinstance(silero, SpeakerDiarizerPort)

    silent = _make_slice(amplitude=0.0)
    active = _make_slice(amplitude=0.25)

    assert (await pyannote.diarize(silent)).speaker_id is None
    active_pyannote = await pyannote.diarize(active)
    assert active_pyannote.speaker_id == "speaker-02"
    assert active_pyannote.confidence == pytest.approx(0.91)

    assert (await silero.diarize(silent)).speaker_id is None
    active_silero = await silero.diarize(active)
    assert active_silero.speaker_id == "speaker-01"
    assert active_silero.confidence > 0.5


def test_hardware_factory_selects_gpu_only_when_cuda_and_vram_budget_met() -> None:
    gpu_caps = HardwareCapabilities(cuda_available=True, vram_mb=8_192.0, device_name="RTX 3070")
    recognizer, diarizer = create_audio_adapters(capabilities=gpu_caps, min_vram_mb=4_096.0)
    assert isinstance(recognizer, FasterWhisperRecognizer)
    assert isinstance(diarizer, PyannoteDiarizer)

    low_vram_caps = HardwareCapabilities(cuda_available=True, vram_mb=2_048.0, device_name="MX450")
    rec_low, diar_low = create_audio_adapters(capabilities=low_vram_caps, min_vram_mb=4_096.0)
    assert isinstance(rec_low, WhisperCppRecognizer)
    assert isinstance(diar_low, SileroVadDiarizer)

    cpu_caps = HardwareCapabilities(cuda_available=False, vram_mb=0.0, device_name="cpu")
    rec_cpu, diar_cpu = create_audio_adapters(capabilities=cpu_caps)
    assert isinstance(rec_cpu, WhisperCppRecognizer)
    assert isinstance(diar_cpu, SileroVadDiarizer)

    detected = detect_hardware_capabilities()
    assert isinstance(detected, HardwareCapabilities)


def _synth_voice_slice(
    f0_hz: float,
    formants_hz: tuple[float, float],
    *,
    start_ms: int,
    duration_ms: int = 2000,
    sample_rate: int = 16000,
) -> AudioSlice:
    n_samples = (sample_rate * duration_ms) // 1000
    t = np.arange(n_samples, dtype=np.float64) / float(sample_rate)
    sig = (
        0.6 * np.sin(2.0 * np.pi * f0_hz * t)
        + 0.3 * np.sin(2.0 * np.pi * formants_hz[0] * t)
        + 0.2 * np.sin(2.0 * np.pi * formants_hz[1] * t)
    )
    sig = (sig / max(float(np.max(np.abs(sig))), 1e-6) * 0.25).astype(np.float32)
    return AudioSlice(
        samples=sig,
        sample_rate=sample_rate,
        start_ms=start_ms,
        end_ms=start_ms + duration_ms,
    )


@pytest.mark.asyncio
async def test_diarizers_distinguish_multiple_speakers_and_segment_turns() -> None:
    diarizer = PyannoteDiarizer(subwindow_ms=500, step_ms=250)

    slice_spk1 = _synth_voice_slice(115.0, (450.0, 1150.0), start_ms=0, duration_ms=1000)
    slice_spk2 = _synth_voice_slice(235.0, (850.0, 2350.0), start_ms=1000, duration_ms=1000)
    slice_spk1_again = _synth_voice_slice(115.0, (450.0, 1150.0), start_ms=2000, duration_ms=1000)

    r1 = await diarizer.diarize(slice_spk1)
    r2 = await diarizer.diarize(slice_spk2)
    r3 = await diarizer.diarize(slice_spk1_again)

    assert r1.speaker_id == "speaker-01"
    assert r2.speaker_id == "speaker-02"
    assert r3.speaker_id == "speaker-01"

    # Combine Speaker 1 (first 1000ms) + Speaker 2 (next 1000ms) in one 2000ms slice
    combined_samples = np.concatenate([slice_spk1.samples, slice_spk2.samples])
    combined_slice = AudioSlice(
        samples=combined_samples,
        sample_rate=16000,
        start_ms=3000,
        end_ms=5000,
    )
    turns = await diarizer.diarize_turns(combined_slice)
    assert len(turns) >= 2
    assert turns[0].speaker_id == "speaker-01"
    assert turns[-1].speaker_id == "speaker-02"
    assert turns[0].start_ms == 3000
    assert turns[-1].end_ms == 5000

    diarizer.reset_session()
    assert diarizer.registry.num_speakers == 0
