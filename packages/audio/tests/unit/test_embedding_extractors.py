"""Unit tests for Day 3 SpeakerEmbeddingExtractor adapters."""

from __future__ import annotations

import numpy as np
import pytest

from meeting_audio.adapters.diarization.embedding_extractors import (
    AcousticSpectralEmbeddingExtractor,
    PretrainedSpeakerEmbeddingExtractor,
    extract_active_speech_samples,
)
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.audio_slice import AudioSlice


def _synth_voice(
    f0_hz: float,
    formants_hz: tuple[float, float],
    duration_s: float = 1.0,
    sample_rate: int = 16000,
    amplitude: float = 0.25,
) -> np.ndarray:
    t = np.arange(int(duration_s * sample_rate), dtype=np.float64) / float(sample_rate)
    sig = (
        0.6 * np.sin(2.0 * np.pi * f0_hz * t)
        + 0.3 * np.sin(2.0 * np.pi * formants_hz[0] * t)
        + 0.2 * np.sin(2.0 * np.pi * formants_hz[1] * t)
    )
    sig = sig / max(float(np.max(np.abs(sig))), 1e-6) * amplitude
    return sig.astype(np.float32)


def test_extract_active_speech_strips_leading_and_trailing_silence() -> None:
    sr = 16000
    silence = np.zeros(int(0.5 * sr), dtype=np.float32)
    speech = _synth_voice(140.0, (500.0, 1500.0), duration_s=0.6, sample_rate=sr)
    mixed = np.concatenate([silence, speech, silence])

    active, speech_ms, conf = extract_active_speech_samples(mixed, sr, energy_threshold=0.02)
    assert speech_ms == pytest.approx(600, abs=25)
    assert active.size == pytest.approx(speech.size, abs=400)
    assert 0.55 <= conf <= 1.0


def test_acoustic_extractor_returns_none_on_silence_or_short_speech() -> None:
    extractor = AcousticSpectralEmbeddingExtractor(min_speech_ms=250)
    sr = 16000

    silent_slice = AudioSlice(
        samples=np.zeros(sr, dtype=np.float32),
        sample_rate=sr,
        start_ms=0,
        end_ms=1000,
    )
    assert extractor.extract(silent_slice) is None

    short_speech = np.concatenate(
        [
            _synth_voice(150.0, (600.0, 1800.0), duration_s=0.15, sample_rate=sr),
            np.zeros(int(0.85 * sr), dtype=np.float32),
        ]
    )
    short_slice = AudioSlice(
        samples=short_speech,
        sample_rate=sr,
        start_ms=0,
        end_ms=1000,
    )
    assert extractor.extract(short_slice) is None


def test_acoustic_extractor_is_gain_invariant_and_discriminates_speakers() -> None:
    extractor = AcousticSpectralEmbeddingExtractor(n_subbands=24)
    sr = 16000

    # Speaker A (low male voice: F0=110 Hz, formants 450/1100 Hz) at two different volumes
    spk_a_normal = AudioSlice(
        samples=_synth_voice(110.0, (450.0, 1100.0), duration_s=1.0, amplitude=0.20),
        sample_rate=sr,
        start_ms=0,
        end_ms=1000,
    )
    spk_a_loud = AudioSlice(
        samples=_synth_voice(110.0, (450.0, 1100.0), duration_s=1.0, amplitude=0.65),
        sample_rate=sr,
        start_ms=1000,
        end_ms=2000,
    )

    # Speaker B (higher female voice: F0=240 Hz, formants 850/2400 Hz)
    spk_b = AudioSlice(
        samples=_synth_voice(240.0, (850.0, 2400.0), duration_s=1.0, amplitude=0.25),
        sample_rate=sr,
        start_ms=2000,
        end_ms=3000,
    )

    emb_a1 = extractor.extract(spk_a_normal)
    emb_a2 = extractor.extract(spk_a_loud)
    emb_b = extractor.extract(spk_b)

    assert emb_a1 is not None and emb_a2 is not None and emb_b is not None
    assert emb_a1.cosine_similarity(emb_a2) > 0.99
    assert emb_a1.cosine_similarity(emb_b) < 0.35

    registry = OnlineSpeakerRegistry()
    assert registry.assign(emb_a1).speaker_id == "speaker-01"
    assert registry.assign(emb_a2).speaker_id == "speaker-01"
    assert registry.assign(emb_b).speaker_id == "speaker-02"


def test_pretrained_extractor_uses_custom_backend_or_fallback() -> None:
    sr = 16000
    clip = AudioSlice(
        samples=_synth_voice(180.0, (700.0, 1900.0), duration_s=0.8),
        sample_rate=sr,
        start_ms=0,
        end_ms=800,
    )

    called_with_len: list[int] = []

    def _custom_embed(samples: np.ndarray, sample_rate: int) -> np.ndarray:
        called_with_len.append(int(samples.size))
        return np.array([0.0, 3.0, 4.0, 0.0], dtype=np.float32)

    extractor = PretrainedSpeakerEmbeddingExtractor(embed_fn=_custom_embed)
    emb = extractor.extract(clip)
    assert emb is not None
    assert len(called_with_len) == 1
    assert np.allclose(emb.vector, np.array([0.0, 0.6, 0.8, 0.0], dtype=np.float32), atol=1e-6)

    # Without custom backend, falls back to AcousticSpectralEmbeddingExtractor
    fallback_extractor = PretrainedSpeakerEmbeddingExtractor()
    fallback_emb = fallback_extractor.extract(clip)
    assert fallback_emb is not None
    assert fallback_emb.dimension == 24
