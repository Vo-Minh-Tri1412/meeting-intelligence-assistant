"""Concrete audio input adapters implementing AudioSourcePort (SP1: Audio Ingestion)."""

from __future__ import annotations

import wave
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Literal

import numpy as np

from meeting_audio.ports.audio_source import AudioSourcePort

PcmOutputFormat = Literal["int16", "float32"]


def _normalize_to_float32(samples: np.ndarray) -> np.ndarray:
    arr = np.asarray(samples)
    if arr.ndim != 1:
        raise ValueError("Audio samples must be a 1-D mono array")
    if arr.dtype == np.dtype(np.int16):
        return np.ascontiguousarray(arr.astype(np.float32) / 32768.0, dtype=np.float32)
    if arr.dtype in (np.dtype(np.float32), np.dtype(np.float64)):
        f32 = np.ascontiguousarray(arr, dtype=np.float32)
        if not np.isfinite(f32).all():
            raise ValueError("Audio samples must not contain NaN or Inf")
        return np.clip(f32, -1.0, 1.0)
    raise TypeError(f"Unsupported sample dtype: {arr.dtype}")


class PcmStreamAudioSource(AudioSourcePort):
    """In-memory or chunked PCM audio source implementing AudioSourcePort."""

    def __init__(
        self,
        samples: np.ndarray,
        *,
        chunk_size_samples: int = 3_200,
        pcm_format: PcmOutputFormat = "int16",
    ) -> None:
        if chunk_size_samples <= 0:
            raise ValueError("chunk_size_samples must be strictly positive")
        if pcm_format not in ("int16", "float32"):
            raise ValueError(f"Unsupported pcm_format: {pcm_format!r}")

        arr = np.asarray(samples)
        self._raw_int16: np.ndarray | None = (
            np.ascontiguousarray(arr, dtype=np.int16).copy()
            if arr.ndim == 1 and arr.dtype == np.dtype(np.int16)
            else None
        )
        self._samples = _normalize_to_float32(arr)
        self._chunk_size = int(chunk_size_samples)
        self._pcm_format: PcmOutputFormat = pcm_format
        self._cursor = 0
        self._closed = False

    def read_chunk(self) -> np.ndarray | None:
        """Read next contiguous float32 chunk in [-1.0, 1.0], or None if exhausted/closed."""
        if self._closed or self._cursor >= self._samples.size:
            return None
        end = min(self._cursor + self._chunk_size, self._samples.size)
        chunk = self._samples[self._cursor : end].copy()
        self._cursor = end
        return chunk

    async def stream_chunks(self) -> AsyncIterator[bytes]:
        """Yield raw PCM byte chunks in the configured pcm_format."""
        while not self._closed and self._cursor < self._samples.size:
            end = min(self._cursor + self._chunk_size, self._samples.size)
            if self._pcm_format == "float32":
                chunk = self._samples[self._cursor : end]
                self._cursor = end
                yield chunk.tobytes()
            elif self._raw_int16 is not None:
                chunk_i16 = self._raw_int16[self._cursor : end]
                self._cursor = end
                yield chunk_i16.tobytes()
            else:
                chunk = self._samples[self._cursor : end]
                self._cursor = end
                scaled = np.clip(
                    np.round(chunk * 32768.0), -32768.0, 32767.0
                ).astype(np.int16)
                yield scaled.tobytes()

    def close(self) -> None:
        """Close the audio source and stop yielding further chunks."""
        self._closed = True


class WavFileAudioSource(AudioSourcePort):
    """16 kHz mono 16-bit PCM WAV file source implementing AudioSourcePort."""

    def __init__(
        self,
        path: str | Path,
        *,
        chunk_size_samples: int = 3_200,
        expected_sample_rate: int = 16_000,
    ) -> None:
        if chunk_size_samples <= 0:
            raise ValueError("chunk_size_samples must be strictly positive")

        self._path = Path(path)
        self._chunk_size = int(chunk_size_samples)
        self._closed = False

        with wave.open(str(self._path), "rb") as wf:
            if wf.getnchannels() != 1:
                raise ValueError(
                    f"WAV file must be mono (1 channel), got {wf.getnchannels()} channels"
                )
            if wf.getsampwidth() != 2:
                raise ValueError(
                    f"WAV file must be 16-bit PCM (2 bytes/sample), got {wf.getsampwidth()}"
                )
            if wf.getframerate() != expected_sample_rate:
                raise ValueError(
                    f"WAV file sample rate must be {expected_sample_rate} Hz, got {wf.getframerate()} Hz"
                )
            raw_bytes = wf.readframes(wf.getnframes())

        self._raw_int16 = np.frombuffer(raw_bytes, dtype=np.int16).copy()
        self._cursor = 0

    def read_chunk(self) -> np.ndarray | None:
        """Read next normalized float32 chunk in [-1.0, 1.0], or None if exhausted/closed."""
        if self._closed or self._cursor >= self._raw_int16.size:
            return None
        end = min(self._cursor + self._chunk_size, self._raw_int16.size)
        slice_i16 = self._raw_int16[self._cursor : end]
        self._cursor = end
        return (slice_i16.astype(np.float32) / 32768.0).copy()

    async def stream_chunks(self) -> AsyncIterator[bytes]:
        """Yield raw 16-bit PCM byte chunks directly from the WAV frames."""
        while not self._closed and self._cursor < self._raw_int16.size:
            end = min(self._cursor + self._chunk_size, self._raw_int16.size)
            slice_i16 = self._raw_int16[self._cursor : end]
            self._cursor = end
            yield slice_i16.tobytes()

    def close(self) -> None:
        """Close the audio source."""
        self._closed = True
