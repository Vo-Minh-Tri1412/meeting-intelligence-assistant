"""Bounded WAV ingestion through VAD/S01/S02 to the shared transcript contract."""

import io
import math
import wave
from dataclasses import dataclass

import numpy as np
from scipy.signal import resample_poly

from meeting_audio.asr.config import CanonicalASRConfig, create_canonical_coordinator
from meeting_audio.asr.offline_scheduler import OfflineState
from meeting_contracts.models.transcript import TranscriptSegment

MAX_AUDIO_BYTES = 24 * 1024 * 1024
MAX_AUDIO_SECONDS = 120


@dataclass(frozen=True)
class DecodedAudio:
    waveform: np.ndarray
    sample_rate: int
    original_sample_rate: int
    duration_s: float


def decode_wav(payload: bytes) -> DecodedAudio:
    if not payload or len(payload) > MAX_AUDIO_BYTES:
        raise ValueError("WAV phải có dữ liệu và không vượt quá 24 MiB.")
    try:
        with wave.open(io.BytesIO(payload), "rb") as stream:
            rate, channels, frames = stream.getframerate(), stream.getnchannels(), stream.getnframes()
            if stream.getsampwidth() != 2 or channels not in (1, 2) or stream.getcomptype() != "NONE":
                raise ValueError("Dùng WAV PCM 16-bit, mono hoặc stereo.")
            if not 8000 <= rate <= 48000 or not 0 < frames <= MAX_AUDIO_SECONDS * rate:
                raise ValueError("WAV cần sample rate 8–48 kHz và thời lượng tối đa 120 giây.")
            raw = stream.readframes(frames)
            if len(raw) != frames * channels * 2:
                raise ValueError("WAV bị thiếu dữ liệu âm thanh.")
    except (wave.Error, EOFError) as exc:
        raise ValueError("Không đọc được WAV PCM 16-bit.") from exc
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if channels == 2:
        samples = samples.reshape(-1, 2).mean(axis=1)
    target_rate = rate if rate in (8000, 16000) else 16000
    if target_rate != rate:
        divisor = math.gcd(rate, target_rate)
        samples = resample_poly(samples, target_rate // divisor, rate // divisor)
    # Polyphase interpolation may overshoot full scale slightly.
    samples = np.ascontiguousarray(np.clip(samples, -1.0, 1.0), dtype=np.float32)
    return DecodedAudio(samples, target_rate, rate, frames / rate)


def transcript_segments(records, meeting_id: str) -> list[TranscriptSegment]:
    """Export authoritative S02 snapshots; a missing speaker remains explicitly unknown."""
    segments = []
    for record in sorted(records, key=lambda item: item.utterance_id):
        audio = record.segment_audio
        if audio is None:
            continue
        if record.offline_state != OfflineState.COMPLETED:
            raise RuntimeError("S02 chưa hoàn tất; không gửi transcript tạm sang LLM.")
        if not record.effective_text.strip():
            continue
        revision = record.effective_revision
        segments.append(TranscriptSegment(
            meeting_id=meeting_id, segment_id=f"segment-{record.utterance_id:06d}",
            sequence=record.utterance_id,
            revision=revision.sequence_number if revision is not None else 1,
            start_ms=round(audio.segment.start_time_s * 1000),
            end_ms=round(audio.segment.end_time_s * 1000), speaker_id=None,
            text=record.effective_text, is_final=True,
        ))
    return segments


def transcribe_wav(payload: bytes, meeting_id: str) -> list[TranscriptSegment]:
    audio = decode_wav(payload)
    config = CanonicalASRConfig(sample_rate=audio.sample_rate)
    # File uploads can arrive faster than real time. Synchronous S02 prevents queue drops.
    with create_canonical_coordinator(config, session_id=meeting_id,
                                      enable_s06b_refinement=False, async_offline=False) as coordinator:
        chunk = round(audio.sample_rate * config.streaming_chunk_ms / 1000)
        for offset in range(0, len(audio.waveform), chunk):
            coordinator.feed_audio(audio.waveform[offset:offset + chunk], first_sample_index=offset)
        coordinator.flush()
        return transcript_segments(coordinator.get_all_utterances(), meeting_id)
