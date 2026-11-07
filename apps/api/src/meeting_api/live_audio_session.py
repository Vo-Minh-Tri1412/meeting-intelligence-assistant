"""F4 boundary adapter. Core producer, windowing and public schema stay authoritative."""

import asyncio
import hashlib
import struct

import numpy as np

from meeting_audio.application._coordinator_binding import CoordinatorBinding
from meeting_audio.application._five_sp import FiveSPPipeline
from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.asr.config import create_canonical_coordinator
from meeting_contracts.models.transcript import TranscriptSegment

HEADER = struct.Struct("<IQI")  # sequence, first source sample, sample count


def decode_frame(data):
    if not isinstance(data, bytes) or not 20 <= len(data) <= 6416:
        raise ValueError("invalid PCM frame size")
    sequence, first, count = HEADER.unpack_from(data)
    if not 1 <= count <= 1600 or len(data) != HEADER.size + count * 4:
        raise ValueError("invalid PCM sample count")
    audio = np.frombuffer(data, dtype="<f4", offset=HEADER.size).astype(np.float32, copy=True)
    if not np.isfinite(audio).all() or np.any(np.abs(audio) > 1):
        raise ValueError("invalid PCM values")
    return sequence, first, audio


class UnknownSpeaker:
    """F4 audio-only integration: preserve unknown identity; no speaker inference."""

    def reset_session(self):
        pass

    async def diarize_turns(self, audio):
        return []


class LiveAudioSession:
    def __init__(self, start, sink, *, factory=create_canonical_coordinator):
        self.stream_id = start["stream_id"]
        self.meeting_id = start["meeting_id"]
        self.offset = start["offset_sample"]
        self.sequence_offset = start["sequence_offset"]
        self.next_sequence = self.sequence_offset
        self.sink, self.factory = sink, factory
        self.pipeline = self.coordinator = None
        self.sequence = self.cursor = 0
        self.last = None
        self.failed = False
        self.closed = False

    def serialize(self, snapshot):
        original = to_transcript_segment(snapshot).model_dump()
        original.update(
            meeting_id=self.meeting_id,
            sequence=original["sequence"] + self.sequence_offset,
            start_ms=original["start_ms"] + self.offset * 1000 // 16000,
            end_ms=None if original["end_ms"] is None else
            original["end_ms"] + self.offset * 1000 // 16000,
            speaker_id=None,
        )
        result = TranscriptSegment.model_validate(original)
        self.next_sequence = max(self.next_sequence, result.sequence + 1)
        return result

    async def initialize(self):
        # The caller retains this task/slot until model construction has really finished.
        self.coordinator = await asyncio.to_thread(
            self.factory, session_id=self.stream_id,
            enable_s06b_refinement=False, async_offline=False,
        )
        router = ResultTranscriptRouter(
            ReconciliationFSM(self.stream_id), serializer=self.serialize,
        )
        bridge = CompletedSegmentBridge(router, UnknownSpeaker())
        binding = CoordinatorBinding(self.coordinator, bridge, self.sink, producer_lifecycle=True)
        self.pipeline = FiveSPPipeline(binding)

    async def feed(self, data):
        if self.failed or self.closed:
            raise ValueError("stream does not accept audio")
        sequence, first, audio = decode_frame(data)
        key = (sequence, first, hashlib.sha256(data).digest())
        if self.last == key:
            return self.ack(sequence, duplicate=True)
        if sequence != self.sequence or first != self.cursor:
            raise ValueError("conflicting duplicate, sequence gap or source cursor gap")
        try:
            await self.pipeline.feed(audio, first_sample_index=first)
            if self.pipeline.received_samples != first + len(audio):
                raise RuntimeError("5SP source acceptance mismatch")
        except BaseException:
            self.failed = True
            raise
        self.cursor += len(audio)
        self.sequence += 1
        self.last = key
        return self.ack(sequence)

    def ack(self, sequence, duplicate=False):
        return dict(type="AUDIO_ACK", stream_id=self.stream_id, sequence=sequence,
                    received_samples=self.cursor, duplicate=duplicate)

    async def close(self):
        if self.closed:
            return
        if self.pipeline is not None:
            await self.pipeline.close()
        elif self.coordinator is not None:
            await asyncio.to_thread(self.coordinator.close)
        self.closed = True

    def stopped(self):
        return dict(type="STOPPED", stream_id=self.stream_id, received_samples=self.cursor,
                    end_sample=self.offset + self.cursor, next_sequence=self.next_sequence,
                    finalization="complete", delivery="relay_accepted")
