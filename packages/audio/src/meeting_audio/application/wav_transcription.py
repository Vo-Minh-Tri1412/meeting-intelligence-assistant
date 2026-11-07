"""Bounded WAV ingestion through VAD/S01/S02 to the shared transcript contract."""

from dataclasses import dataclass

import numpy as np

from meeting_audio.application.wav_reader import AudioSource, open_wav, wav_blocks
from meeting_audio.asr.config import CanonicalASRConfig, create_canonical_coordinator
from meeting_audio.asr.offline_scheduler import OfflineState
from meeting_audio.settings import AudioSettings
from meeting_contracts.models.transcript import TranscriptSegment


@dataclass(frozen=True)
class DecodedAudio:
    waveform: np.ndarray
    sample_rate: int
    original_sample_rate: int
    duration_s: float


class ASRSegmentError(RuntimeError):
    """A file could not produce a final S02 result for a known source interval."""

    def __init__(self, start: float, end: float, detail: str | None = None):
        interval = f"{start:.2f}–{end:.2f} seconds"
        reason = (detail or "").lower()
        if any(marker in reason for marker in ("allocate memory", "out of memory", "bad_alloc")):
            message = f"Not enough memory for S02 transcription at {interval}."
        else:
            message = f"S02 could not complete transcription at {interval}."
        super().__init__(message)


def decode_wav(payload: bytes, settings: AudioSettings | None = None) -> DecodedAudio:
    """Compatibility helper for callers explicitly requesting an in-memory waveform."""
    settings = settings or AudioSettings()
    with open_wav(payload, settings) as (reader, info):
        samples = np.concatenate([block for _, block in wav_blocks(reader, info, settings)])
        return DecodedAudio(samples, info.sample_rate, info.original_sample_rate, info.duration_s)


def transcript_segments(records, meeting_id: str) -> list[TranscriptSegment]:
    """Export authoritative S02 snapshots; a missing speaker remains explicitly unknown."""
    segments = []
    for record in sorted(records, key=lambda item: item.utterance_id):
        audio = record.segment_audio
        if audio is None:
            continue
        if record.offline_state != OfflineState.COMPLETED:
            raise ASRSegmentError(
                audio.segment.start_time_s, audio.segment.end_time_s,
                getattr(record, "offline_error", None),
            )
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


def transcribe_wav(source: AudioSource, meeting_id: str,
                   settings: AudioSettings | None = None) -> list[TranscriptSegment]:
    settings = settings or AudioSettings()
    segments = []
    with open_wav(source, settings) as (reader, info):
        config = CanonicalASRConfig(
            sample_rate=info.sample_rate,
            max_segment_seconds=settings.max_asr_segment_seconds,
        )
        # Keep one session across file blocks; synchronous S02 avoids burst-upload queue drops.
        with create_canonical_coordinator(config, session_id=meeting_id,
                                          enable_s06b_refinement=False, async_offline=False) as coordinator:
            def collect():
                for record in coordinator.get_all_utterances():
                    if record.segment_audio is not None:
                        segments.extend(transcript_segments([record], meeting_id))
                        coordinator.release_completed_audio(record.utterance_id)

            for offset, block in wav_blocks(reader, info, settings):
                coordinator.feed_audio(block, first_sample_index=offset)
                collect()
            coordinator.flush()
            collect()
    return segments
