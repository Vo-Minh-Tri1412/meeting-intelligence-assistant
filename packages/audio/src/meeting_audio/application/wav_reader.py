"""Seekable WAV reader with bounded blocks and phase-aligned resampling halos."""

import io
import math
import wave
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

import numpy as np
from scipy.signal import firwin, resample_poly

from meeting_audio.settings import AudioSettings

AudioSource = bytes | Path | BinaryIO


@dataclass(frozen=True)
class WavInfo:
    original_sample_rate: int
    sample_rate: int
    channels: int
    frames: int

    @property
    def duration_s(self) -> float:
        return self.frames / self.original_sample_rate


@contextmanager
def open_wav(source: AudioSource, settings: AudioSettings):
    owned = isinstance(source, (bytes, Path))
    stream = io.BytesIO(source) if isinstance(source, bytes) else source.open("rb") if isinstance(source, Path) else source
    try:
        stream.seek(0, 2)
        size = stream.tell()
        stream.seek(0)
        if not 0 < size <= settings.max_upload_bytes:
            raise ValueError(f"WAV phải có dữ liệu và không vượt quá {settings.max_upload_bytes} byte.")
        try:
            with wave.open(stream, "rb") as reader:
                rate, channels, frames = reader.getframerate(), reader.getnchannels(), reader.getnframes()
                if reader.getsampwidth() != 2 or channels not in (1, 2) or reader.getcomptype() != "NONE":
                    raise ValueError("Dùng WAV PCM 16-bit, mono hoặc stereo.")
                if not 8000 <= rate <= 48000 or frames <= 0:
                    raise ValueError("WAV cần sample rate 8–48 kHz và có dữ liệu âm thanh.")
                if settings.max_duration_seconds is not None and frames / rate > settings.max_duration_seconds:
                    raise ValueError(f"WAV vượt giới hạn đã cấu hình: {settings.max_duration_seconds:g} giây.")
                # WAV's declared data chunk can exceed the actual file length.
                reader.setpos(frames - 1)
                if len(reader.readframes(1)) != channels * 2:
                    raise ValueError("WAV bị thiếu dữ liệu âm thanh.")
                reader.rewind()
                yield reader, WavInfo(rate, rate if rate in (8000, 16000) else 16000, channels, frames)
        except (wave.Error, EOFError) as exc:
            raise ValueError("Không đọc được WAV PCM 16-bit.") from exc
    finally:
        if owned:
            stream.close()


def wav_blocks(reader: wave.Wave_read, info: WavInfo, settings: AudioSettings):
    """Yield contiguous ASR sample indices without padding each block boundary with zeros."""
    rate = info.original_sample_rate
    block = max(1, round(settings.read_block_seconds * rate))
    divisor = math.gcd(rate, info.sample_rate)
    up, down = info.sample_rate // divisor, rate // divisor
    # Explicit FIR fixes the halo extent independently of SciPy's default design.
    half = 10 * max(up, down)
    kernel = firwin(2 * half + 1, 1 / max(up, down), window=("kaiser", 5.0)) if up != down else None
    halo = math.ceil(half / up) + down
    for start in range(0, info.frames, block):
        end = min(start + block, info.frames)
        left = max(0, (start - halo) // down * down) if up != down else start
        right = min(info.frames, end + halo) if up != down else end
        reader.setpos(left)
        raw = reader.readframes(right - left)
        if len(raw) != (right - left) * info.channels * 2:
            raise ValueError("WAV bị thiếu dữ liệu âm thanh.")
        samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
        if info.channels == 2:
            samples = samples.reshape(-1, 2).mean(axis=1)
        out_start = (start * up + down - 1) // down
        if up != down:
            samples = resample_poly(samples, up, down, window=kernel)
            offset = left * up // down
            out_end = (end * up + down - 1) // down
            samples = samples[out_start - offset:out_end - offset]
        yield out_start, np.ascontiguousarray(np.clip(samples, -1.0, 1.0), dtype=np.float32)
