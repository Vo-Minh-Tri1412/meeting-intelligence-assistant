"""Fault injection for existing timed-word orchestration; ports unchanged."""

from copy import deepcopy

import numpy as np
import pytest

import meeting_audio.application.streaming_pipeline as module
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult


class Recognizer:
    def __init__(self):
        self.calls = 0
        self.fail = False

    async def transcribe(self, audio_slice):
        self.calls += 1
        if self.fail:
            raise RuntimeError("inference injected")
        return [WordResult("kept", 100, 300)]


class Diarizer:
    def __init__(self):
        self.calls = 0

    async def diarize(self, audio_slice):
        self.calls += 1
        return SpeakerResult("A")


def pipeline():
    return module.StreamingPipeline("m", Recognizer(), Diarizer(), PipelineConfig(sample_rate=1000))


def fail(snapshot):
    raise RuntimeError("serialization injected")


@pytest.mark.asyncio
async def test_m4_legacy_window_serializer_failure_keeps_audio_fsm_and_acquisition(monkeypatch):
    p = pipeline()
    before = deepcopy(p.fsm.__dict__)
    serializer = module.to_transcript_segment
    monkeypatch.setattr(module, "to_transcript_segment", fail)
    with pytest.raises(RuntimeError, match="serialization"):
        await p.process_samples(np.zeros(2000, dtype=np.float32))
    assert p.ring_buffer.read_pointer == 0
    assert p.fsm.__dict__ == before
    monkeypatch.setattr(module, "to_transcript_segment", serializer)
    out = await p.process_samples(np.empty(0, dtype=np.float32))
    assert out[0].revision == 1 and out[0].sequence == 1
    assert p._recognizer.calls == p._diarizer.calls == 1


@pytest.mark.asyncio
async def test_m4_legacy_tail_inference_failure_preserves_tail_for_close_retry():
    p = pipeline()
    await p.process_samples(np.zeros(1000, dtype=np.float32))
    p._recognizer.fail = True
    with pytest.raises(RuntimeError, match="inference"):
        await p.close_meeting()
    assert p.ring_buffer.read_pointer == 0 and p.ring_buffer.available_samples == 1000
    p._recognizer.fail = False
    out = await p.close_meeting()
    assert out[-1].is_final and out[-1].text == "kept"
    assert await p.close_meeting() == []


@pytest.mark.asyncio
async def test_m4_legacy_tail_serializer_failure_preserves_state_and_cached_inference(monkeypatch):
    p = pipeline()
    await p.process_samples(np.zeros(1000, dtype=np.float32))
    before = deepcopy(p.fsm.__dict__)
    serializer = module.to_transcript_segment
    monkeypatch.setattr(module, "to_transcript_segment", fail)
    with pytest.raises(RuntimeError):
        await p.close_meeting()
    assert p.ring_buffer.available_samples == 1000 and p.fsm.__dict__ == before
    monkeypatch.setattr(module, "to_transcript_segment", serializer)
    out = await p.close_meeting()
    assert out[-1].is_final and out[-1].revision == 2
    assert p._recognizer.calls == p._diarizer.calls == 1


@pytest.mark.asyncio
async def test_m4_legacy_second_window_failure_retains_prior_output_on_close(monkeypatch):
    p = pipeline()
    serializer = module.to_transcript_segment
    count = 0

    def fail_second(snapshot):
        nonlocal count
        count += 1
        if count == 2:
            raise RuntimeError("second window injected")
        return serializer(snapshot)

    monkeypatch.setattr(module, "to_transcript_segment", fail_second)
    with pytest.raises(RuntimeError):
        await p.process_samples(np.zeros(3500, dtype=np.float32))
    assert p.ring_buffer.read_pointer == 1500
    assert len(p._pending_segments) == 1
    monkeypatch.setattr(module, "to_transcript_segment", serializer)
    out = await p.close_meeting()
    assert [s.revision for s in out] == [1, 2, 3]
    assert out[-1].is_final and p._recognizer.calls == p._diarizer.calls == 2


@pytest.mark.asyncio
async def test_m4_legacy_finalization_serializer_failure_does_not_finalize_permanently(monkeypatch):
    p = pipeline()
    first = (await p.process_samples(np.zeros(2000, dtype=np.float32)))[0]
    serializer = module.to_transcript_segment
    monkeypatch.setattr(module, "to_transcript_segment", fail)
    with pytest.raises(RuntimeError):
        await p.close_meeting()
    assert p.fsm._active is not None and p.fsm._active.revision == first.revision
    monkeypatch.setattr(module, "to_transcript_segment", serializer)
    final = (await p.close_meeting())[0]
    assert final.revision == first.revision+1 and final.is_final
