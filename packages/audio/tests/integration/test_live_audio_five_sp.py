"""F4 frame adapter through real ring/slicer; acoustic fixtures are explicit."""

from uuid import uuid4

import numpy as np
import pytest

from meeting_api.live_audio_session import HEADER, LiveAudioSession, decode_frame
from meeting_audio.application._five_sp import FiveSPPipeline
from meeting_audio.application.reconciliation_fsm import SegmentSnapshot, SegmentState
from packages.audio.tests.integration.test_f1_five_sp import CaptureBinding


def start(**changes):
    return dict(stream_id=str(uuid4()), meeting_id="meeting", offset_sample=32000,
                sequence_offset=10, **changes)


def packet(seq, first, audio):
    return HEADER.pack(seq, first, len(audio)) + np.asarray(audio, dtype="<f4").tobytes()


@pytest.mark.asyncio
@pytest.mark.parametrize("length", [1, 1599, 1600, 31999, 32001, 68123])
async def test_actual_ring_slicer_exact_source_eof_and_duplicate(length):
    binding = CaptureBinding()
    session = LiveAudioSession(start(), None)
    session.pipeline = FiveSPPipeline(binding)
    audio = np.random.default_rng(14).uniform(-.2, .2, length).astype(np.float32)
    for seq, first in enumerate(range(0, length, 1600)):
        data = packet(seq, first, audio[first:first+1600])
        ack = await session.feed(data)
        assert ack["received_samples"] == min(first+1600, length)
        assert (await session.feed(data))["duplicate"]
    await session.close()
    actual = np.concatenate([x for _, x in binding.calls])
    np.testing.assert_array_equal(actual, audio)
    assert session.pipeline.source.cursor == session.cursor == length
    assert session.stopped()["end_sample"] == 32000+length
    assert binding.closed


@pytest.mark.parametrize("data", [b"", b"x"*6417, HEADER.pack(0, 0, 2)+b"\0"*4,
                                  packet(0, 0, [np.nan]), packet(0, 0, [np.inf]),
                                  packet(0, 0, [1.01])])
def test_invalid_pcm(data):
    with pytest.raises(ValueError):
        decode_frame(data)


@pytest.mark.asyncio
async def test_gap_conflicting_duplicate_and_mutated_failure_are_not_replayed():
    binding = CaptureBinding()
    s = LiveAudioSession(start(), None)
    s.pipeline = FiveSPPipeline(binding)
    await s.feed(packet(0, 0, [0]))
    for data in (packet(0, 0, [.1]), packet(2, 1, [0]), packet(1, 2, [0])):
        with pytest.raises(ValueError):
            await s.feed(data)
    binding.fail = True
    with pytest.raises(RuntimeError):
        for seq in range(1, 22):
            await s.feed(packet(seq, s.cursor, np.zeros(1600, np.float32)))
    assert s.failed
    with pytest.raises(ValueError, match="does not accept"):
        await s.feed(packet(s.sequence, s.cursor, [0]))


@pytest.mark.asyncio
async def test_two_sessions_are_independent():
    a, b = LiveAudioSession(start(), None), LiveAudioSession(start(), None)
    for s in (a, b):
        s.pipeline = FiveSPPipeline(CaptureBinding())
    await a.feed(packet(0, 0, [0, 0]))
    await b.feed(packet(0, 0, [0]))
    assert a.cursor == 2 and b.cursor == 1 and a.stream_id != b.stream_id
    await a.close()
    await b.close()


def test_mapping_preserves_revision_id_and_meeting_timeline():
    s = LiveAudioSession(start(), None)
    snapshot = SegmentSnapshot(segment_id=f"{s.stream_id}-seg-1", meeting_id=s.stream_id,
                               sequence=1, revision=2, start_ms=250, end_ms=700,
                               speaker_id=None, text="fixture", state=SegmentState.FINALIZED,
                               is_final=True)
    mapped = s.serialize(snapshot)
    assert mapped.meeting_id == "meeting" and mapped.start_ms == 2250
    assert mapped.end_ms == 2700 and mapped.sequence == 11
    assert mapped.segment_id == snapshot.segment_id and mapped.revision == 2
    assert s.next_sequence == 12
