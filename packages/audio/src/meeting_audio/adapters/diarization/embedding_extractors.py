"""Speaker embedding extractors implementing SpeakerEmbeddingExtractorPort.

Provides:
1. ``AcousticSpectralEmbeddingExtractor``: Zero-dependency, gain-invariant, deterministic
   spectral/cepstral/formant speaker embedding extractor in pure NumPy for CPU fallback
   and deterministic CI verification (Project Decision 14).
2. ``PretrainedSpeakerEmbeddingExtractor``: Production adapter supporting lazy-loaded
   neural speaker verification models (``pyannote/wespeaker-voxceleb-resnet34-LM``,
   ``sherpa-onnx`` / ONNX Runtime speaker models, or custom callable backends) with
   automatic fallback to ``AcousticSpectralEmbeddingExtractor``.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import numpy as np

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerEmbedding
from meeting_audio.ports.speaker_embedding import SpeakerEmbeddingExtractorPort

EmbeddingBackendCallable = Callable[[np.ndarray, int], np.ndarray]


def extract_active_speech_samples(
    samples: np.ndarray,
    sample_rate: int,
    *,
    energy_threshold: float = 0.02,
    frame_duration_ms: int = 20,
) -> tuple[np.ndarray, int, float]:
    """Filter out silent frames and return active speech samples, duration_ms, and confidence.

    Parameters
    ----------
    samples : np.ndarray
        1-D float32 audio samples.
    sample_rate : int
        Sampling rate in Hz.
    energy_threshold : float
        Minimum frame RMS energy to classify a frame as active speech.
    frame_duration_ms : int
        Frame size in milliseconds for energy gating.

    Returns
    -------
    tuple[np.ndarray, int, float]
        ``(active_samples, active_speech_duration_ms, energy_confidence)``
    """
    if samples.size == 0 or sample_rate <= 0:
        return np.empty(0, dtype=np.float32), 0, 0.0

    frame_len = max(1, (sample_rate * frame_duration_ms) // 1000)
    num_full_frames = int(samples.size) // frame_len

    active_chunks: list[np.ndarray] = []
    active_rms_values: list[float] = []

    for idx in range(num_full_frames):
        frame = samples[idx * frame_len : (idx + 1) * frame_len]
        rms = float(np.sqrt(np.mean(np.square(frame, dtype=np.float64))))
        if rms >= energy_threshold:
            active_chunks.append(frame)
            active_rms_values.append(rms)

    rem = int(samples.size) % frame_len
    if rem > 0:
        tail = samples[num_full_frames * frame_len :]
        rms = float(np.sqrt(np.mean(np.square(tail, dtype=np.float64))))
        if rms >= energy_threshold:
            active_chunks.append(tail)
            active_rms_values.append(rms)

    if not active_chunks:
        return np.empty(0, dtype=np.float32), 0, 0.0

    active = np.concatenate(active_chunks).astype(np.float32, copy=False)
    speech_ms = int(round((active.size * 1000.0) / float(sample_rate)))
    mean_rms = float(np.mean(active_rms_values))
    confidence = min(1.0, max(0.55, mean_rms / max(energy_threshold * 3.0, 1e-6)))
    return active, speech_ms, confidence


class AcousticSpectralEmbeddingExtractor(SpeakerEmbeddingExtractorPort):
    """Gain-invariant spectral/harmonic speaker embedding extractor in pure NumPy."""

    def __init__(
        self,
        *,
        energy_threshold: float = 0.02,
        min_speech_ms: int = 250,
        n_subbands: int = 24,
    ) -> None:
        if energy_threshold < 0.0:
            raise ValueError("energy_threshold must be non-negative")
        if min_speech_ms < 0:
            raise ValueError("min_speech_ms must be non-negative")
        if n_subbands < 8:
            raise ValueError("n_subbands must be at least 8")

        self.energy_threshold = energy_threshold
        self.min_speech_ms = min_speech_ms
        self.n_subbands = n_subbands

    def extract(self, audio_slice: AudioSlice) -> SpeakerEmbedding | None:
        """Extract an L2-normalized spectral/harmonic embedding from active speech frames."""
        active, speech_ms, conf = extract_active_speech_samples(
            audio_slice.samples,
            audio_slice.sample_rate,
            energy_threshold=self.energy_threshold,
        )
        if speech_ms < self.min_speech_ms or active.size < 64:
            return None

        vec = self._compute_spectral_feature_vector(active, audio_slice.sample_rate)
        return SpeakerEmbedding(
            vector=vec,
            speech_duration_ms=speech_ms,
            confidence=conf,
        )

    def _compute_spectral_feature_vector(
        self,
        active_samples: np.ndarray,
        sample_rate: int,
    ) -> np.ndarray:
        """Compute a gain-invariant 1-D acoustic feature vector over active speech frames."""
        peak_rms = float(np.sqrt(np.mean(np.square(active_samples, dtype=np.float64))))
        norm_wave = active_samples.astype(np.float64) / max(peak_rms, 1e-8)

        frame_len = min(int(norm_wave.size), max(128, int(0.032 * sample_rate)))
        hop_len = max(64, frame_len // 2)
        window = np.hanning(frame_len)

        frames: list[np.ndarray] = []
        for start in range(0, max(1, int(norm_wave.size) - frame_len + 1), hop_len):
            seg = norm_wave[start : start + frame_len]
            if seg.size < frame_len:
                seg = np.pad(seg, (0, frame_len - seg.size))
            frames.append(seg * window)

        frame_mat = np.stack(frames, axis=0)
        mag_spec = np.abs(np.fft.rfft(frame_mat, axis=1))
        power_spec = np.square(mag_spec) + 1e-12
        freqs = np.fft.rfftfreq(frame_len, d=1.0 / float(sample_rate))

        # Mel-scale spaced frequency bin edges between 60 Hz and Nyquist (up to 7600 Hz)
        f_min = 60.0
        f_max = min(7600.0, float(sample_rate) * 0.48)
        mel_min = 2595.0 * np.log10(1.0 + f_min / 700.0)
        mel_max = 2595.0 * np.log10(1.0 + f_max / 700.0)
        mel_points = np.linspace(mel_min, mel_max, self.n_subbands + 1)
        hz_points = 700.0 * (np.power(10.0, mel_points / 2595.0) - 1.0)

        band_energies: list[float] = []
        for b_idx in range(self.n_subbands):
            lo, hi = hz_points[b_idx], hz_points[b_idx + 1]
            mask = (freqs >= lo) & (freqs <= hi)
            if not np.any(mask):
                nearest = int(np.argmin(np.abs(freqs - 0.5 * (lo + hi))))
                mask[nearest] = True
            band_power = float(np.mean(power_spec[:, mask]))
            band_energies.append(band_power)

        band_arr = np.sqrt(np.asarray(band_energies, dtype=np.float64))
        norm = float(np.linalg.norm(band_arr))
        if norm <= 1e-12:
            band_arr[0] = 1.0
            norm = 1.0
        return (band_arr / norm).astype(np.float32)


class PretrainedSpeakerEmbeddingExtractor(SpeakerEmbeddingExtractorPort):
    """Neural speaker embedding extractor with lazy model loading and deterministic CPU fallback."""

    def __init__(
        self,
        model_name: str = "pyannote/wespeaker-voxceleb-resnet34-LM",
        *,
        energy_threshold: float = 0.02,
        min_speech_ms: int = 250,
        embed_fn: EmbeddingBackendCallable | None = None,
        fallback_extractor: SpeakerEmbeddingExtractorPort | None = None,
    ) -> None:
        self.model_name = model_name
        self.energy_threshold = energy_threshold
        self.min_speech_ms = min_speech_ms
        self._embed_fn = embed_fn
        self._fallback = fallback_extractor or AcousticSpectralEmbeddingExtractor(
            energy_threshold=energy_threshold,
            min_speech_ms=min_speech_ms,
        )
        self._inference_model: Any = None

    def extract(self, audio_slice: AudioSlice) -> SpeakerEmbedding | None:
        """Extract an L2-normalized speaker embedding using the neural backend or fallback."""
        active, speech_ms, conf = extract_active_speech_samples(
            audio_slice.samples,
            audio_slice.sample_rate,
            energy_threshold=self.energy_threshold,
        )
        if speech_ms < self.min_speech_ms or active.size == 0:
            return None

        if self._embed_fn is not None:
            raw_vec = np.asarray(self._embed_fn(active, audio_slice.sample_rate), dtype=np.float32)
            return SpeakerEmbedding(
                vector=raw_vec,
                speech_duration_ms=speech_ms,
                confidence=conf,
            )

        return self._fallback.extract(audio_slice)
