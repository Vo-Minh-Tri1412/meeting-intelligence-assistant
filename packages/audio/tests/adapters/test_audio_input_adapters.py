from __future__ import annotations

import wave
from pathlib import Path

import numpy as np
import pytest

from meeting_audio import PcmStreamAudioSource, WavFileAudioSource
from meeting_audio.ports.audio_source import AudioSourcePort


@pytest.mark.asyncio
async def test_pcm_stream_audio_source_implements_port_and_streams_bytes() -> None:
    samples = np.linspace(-0.5, 0.5, 5_000, dtype=np.float32)
    source = PcmStreamAudioSource(samples, chunk_size_samples=2_000, pcm_format="float32")
    assert isinstance(source, AudioSourcePort)

    chunks = [chunk async for chunk in source.stream_chunks()]
    assert [len(c) for c in chunks] == [2_000 * 4, 2_000 * 4, 1_000 * 4]
    reconstructed = np.concatenate([np.frombuffer(c, dtype=np.float32) for c in chunks])
    np.testing.assert_allclose(reconstructed, samples, atol=1e-6)


def test_pcm_stream_audio_source_read_chunk_normalizes_int16_and_stops_on_close() -> None:
    raw_int16 = np.array([-32768, 0, 16384], dtype=np.int16)
    source = PcmStreamAudioSource(raw_int16, chunk_size_samples=2)

    first = source.read_chunk()
    assert first is not None
    assert first.dtype == np.float32
    np.testing.assert_allclose(first, np.array([-1.0, 0.0], dtype=np.float32), atol=1e-4)

    source.close()
    assert source.read_chunk() is None


@pytest.mark.asyncio
async def test_wav_file_audio_source_reads_16khz_mono_wav_and_rejects_invalid_format(
    tmp_path: Path,
) -> None:
    wav_path = tmp_path / "meeting.wav"
    samples_i16 = np.arange(4_000, dtype=np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16_000)
        wf.writeframes(samples_i16.tobytes())

    source = WavFileAudioSource(wav_path, chunk_size_samples=1_600)
    assert isinstance(source, AudioSourcePort)
    byte_chunks = [c async for c in source.stream_chunks()]
    assert [len(c) for c in byte_chunks] == [1_600 * 2, 1_600 * 2, 800 * 2]

    # Reject stereo WAV
    stereo_path = tmp_path / "stereo.wav"
    with wave.open(str(stereo_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(16_000)
        wf.writeframes(samples_i16.tobytes())

    with pytest.raises(ValueError, match="mono"):
        WavFileAudioSource(stereo_path)
