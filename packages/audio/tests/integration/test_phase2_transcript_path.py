"""Actual external VAD/service/projector to public transcript; fake acoustic decoder.

Opt in with MIA_VAD_ASR_SOURCE_ROOT. No source copying or neural inference.
"""

import importlib
import os
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    Identity,
    ObservationError,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.domain.speaker_turn import SpeakerTurn


@pytest.fixture
def source(monkeypatch):
    root = os.environ.get("MIA_VAD_ASR_SOURCE_ROOT")
    if not root:
        pytest.skip("set MIA_VAD_ASR_SOURCE_ROOT for actual VAD/service/projector")
    assert (Path(root) / "VAD/pipeline/ingest.py").is_file()
    monkeypatch.syspath_prepend(root)
    return Path(root)


def waveform(sr):
    rng = np.random.default_rng(42)
    t = np.arange(sr * 3) / sr
    audio = (rng.standard_normal(t.size) * .002).astype(np.float32)
    active = (t >= .7) & (t < 1.8)
    voiced = sum(np.sin(2 * np.pi * 120 * k * t) / k for k in range(1, 15))
    audio[active] += (.1 * voiced[active]).astype(np.float32)
    return audio


class Turns:
    def reset_session(self):
        pass

    async def diarize_turns(self, audio_slice):
        return [SpeakerTurn(audio_slice.start_ms, audio_slice.end_ms, "fixture-A")]


def service():
    return importlib.import_module("ASR.service").ASRTranscriptionService(
        importlib.import_module("ASR.fake_backend").FakeASRBackend(with_words=False)
    )


def make_result(segment, mode):
    contracts = importlib.import_module("ASR.contracts")
    projector = importlib.import_module("ASR.projector").ASRResultProjector()
    if mode == "untimed":
        return service().process_segment(segment)[1]
    words = (contracts.WordResult("xin", .1, .2, None),
             contracts.WordResult("chào", None, None, None))
    if mode == "malformed":
        # Contract objects permit optional timing; projector may reject malformed pairs.
        words = (contracts.WordResult("xin", None, .2, None),)
    raw = contracts.ASRResult(segment.segment_id, "xin chào", words=words)
    return projector.project(raw, segment)


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
@pytest.mark.parametrize("chunk", [137, 1600])
@pytest.mark.parametrize("mode", ["untimed", "mixed"])
async def test_m5_real_vad_service_normalization_fsm_serializer(source, sr, chunk, mode):
    handoff_cls = importlib.import_module("VAD.pipeline.streaming_handoff").StreamingAudioHandoffBuffer
    handoff = handoff_cls(sample_rate=sr)
    audio = waveform(sr)
    segments = []
    for pos in range(0, len(audio), chunk):
        segments.extend(handoff.feed(audio[pos:pos+chunk]))
    segments.extend(handoff.flush())
    assert segments and handoff.flush() == []
    reference = handoff_cls(sample_rate=sr)
    expected = reference.feed(audio) + reference.flush()
    assert [(s.speech_start_time_s, s.speech_end_time_s) for s in segments] == [
        (s.speech_start_time_s, s.speech_end_time_s) for s in expected]
    r = ResultTranscriptRouter(ReconciliationFSM("meeting"))
    bridge = CompletedSegmentBridge(r, Turns())
    originals, emitted = [], []
    for ordinal, segment in enumerate(segments):
        np.testing.assert_array_equal(segment.waveform,
                                      audio[segment.crop_start_sample:segment.crop_end_sample])
        assert segment.speech_start_time_s - segment.crop_start_time_s == pytest.approx(.08)
        projected = make_result(segment, mode)
        originals.append(projected.text)
        key = Identity("meeting", 0, str(segment.segment_id), ordinal, 0, ordinal)
        out = await bridge.accept_completed(segment, projected, key)
        assert out and all(p.speaker_id is None for p in out)  # S1: unconfirmed
        emitted.extend(out)
        assert await bridge.accept_completed(segment, projected, key) == ()
        normalized = r.fsm._reliable_state.history[key.base].result
        if mode == "mixed":
            assert normalized.words[0].session_start_s == pytest.approx(segment.crop_start_time_s+.1)
            assert normalized.words[1].session_start_s is None
            assert normalized.words[0].confidence is None
    finals = await bridge.flush()
    assert [p.text for p in finals] == originals
    assert all(p.is_final and p.revision == 2 for p in finals)
    assert [p.segment_id for p in finals] == [p.segment_id for p in emitted]
    assert await bridge.flush() == ()
    received = []
    r.deliver(received.append)
    assert received == emitted + list(finals)
    await bridge.reset()
    handoff.reset()
    assert handoff.next_sample_index == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_m5_resync_retains_pre_gap_transcript_and_resets_epoch(source, sr):
    cls = importlib.import_module("VAD.pipeline.streaming_handoff").StreamingAudioHandoffBuffer
    handoff, audio = cls(sample_rate=sr), waveform(sr)
    cut = int(1.5 * sr)
    assert handoff.feed(audio[:cut]) == []
    old = handoff.resync(3*sr)
    assert old, "active speech before the gap must be emitted"
    r = ResultTranscriptRouter(ReconciliationFSM("meeting"))
    bridge = CompletedSegmentBridge(r, Turns())
    first = await bridge.accept_completed(old[0], make_result(old[0], "untimed"),
                                          Identity("meeting", 0, "before-gap", 0, 0, 0))
    after = handoff.feed(audio, first_sample_index=3*sr) + handoff.flush()
    assert after
    result = await bridge.accept_completed(after[0], make_result(after[0], "untimed"),
                                           Identity("meeting", 1, "after-gap", 0, 0, 0))
    assert result[0].is_final and result[0].segment_id == first[0].segment_id
    assert result[1].sequence > first[0].sequence
    assert result[1].start_ms >= 3000
    assert len(await bridge.flush()) == 1
    assert await bridge.flush() == ()


@pytest.mark.asyncio
async def test_m5_actual_coordinator_event_contract_reaches_transcript(source):
    cls = importlib.import_module("VAD.pipeline.streaming_handoff").StreamingAudioHandoffBuffer
    handoff = cls(sample_rate=16000)
    segments = handoff.feed(waveform(16000)) + handoff.flush()
    segment = segments[0]
    projected = make_result(segment, "untimed")
    events = importlib.import_module("ASR.coordinator")
    event = events.TranscriptEvent(events.TranscriptEventType.OFFLINE_FINAL, 0,
                                   segment.segment_id, projected.text, True, "offline", 3.,
                                   projected_result=projected)
    r = ResultTranscriptRouter(ReconciliationFSM("meeting"))
    context = dict(identity=Identity("meeting", 0, "offline-0", 0, 0, 0),
                   start_ms=round(segment.speech_start_time_s*1000),
                   end_ms=round(segment.speech_end_time_s*1000),
                   support_start_ms=round(segment.crop_start_time_s*1000),
                   support_end_ms=round(segment.crop_end_time_s*1000), final=True)
    out = r.accept_coordinator_event(event, **context)
    assert out[-1].is_final and out[-1].text == projected.text
    assert r.accept_coordinator_event(event, **context) == ()
    with pytest.raises(ObservationError):
        r.accept_coordinator_event(replace(event, text="conflict"), **context)


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_m5_malformed_actual_projector_result_never_commits(source, sr):
    cls = importlib.import_module("VAD.pipeline.streaming_handoff").StreamingAudioHandoffBuffer
    handoff = cls(sample_rate=sr)
    segment = (handoff.feed(waveform(sr)) + handoff.flush())[0]
    r = ResultTranscriptRouter(ReconciliationFSM("meeting"))
    bridge = CompletedSegmentBridge(r, Turns())
    with pytest.raises(ValueError):
        projected = make_result(segment, "malformed")
        await bridge.accept_completed(segment, projected, Identity("meeting", 0, "bad", 0, 0, 0))
    assert r.fsm._sequence_counter == 0 and r.pending_output == ()


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_m5_recorded_test_data_waveform_structural_path(source, sr):
    import soundfile as sf
    from scipy.signal import resample_poly

    path = source / "test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000001.mp3"
    assert path.is_file()
    with sf.SoundFile(path) as recording:
        audio = recording.read(frames=recording.samplerate*5, dtype="float32", always_2d=True)
        original_sr = recording.samplerate
    audio = audio.mean(axis=1)
    divisor = np.gcd(sr, original_sr)
    audio = resample_poly(audio, sr//divisor, original_sr//divisor).astype(np.float32)
    cls = importlib.import_module("VAD.pipeline.streaming_handoff").StreamingAudioHandoffBuffer
    handoff = cls(sample_rate=sr)
    segments = []
    for pos in range(0, len(audio), 137):
        segments.extend(handoff.feed(audio[pos:pos+137]))
    segments.extend(handoff.flush())
    assert segments, "recorded fixture must exercise real VAD speech output"
    r = ResultTranscriptRouter(ReconciliationFSM("meeting"))
    bridge = CompletedSegmentBridge(r, Turns())
    for i, segment in enumerate(segments):
        out = await bridge.accept_completed(segment, make_result(segment, "untimed"),
                                            Identity("meeting", 0, str(i), i, 0, i))
        assert out[0].text == "xin chào"
    assert len(await bridge.flush()) == len(segments)
