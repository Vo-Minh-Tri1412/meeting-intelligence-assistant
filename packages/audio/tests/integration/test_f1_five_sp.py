"""F1 deterministic boundary proofs; native coordinator, fixture acoustic models."""

import hashlib
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pytest

from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.application._asr_normalization import (
    Coordinates,
    CropBounds,
    normalize_asr_result,
)
from meeting_audio.application._coordinator_binding import CoordinatorBinding, RuntimeGateError
from meeting_audio.application._five_sp import FiveSPPipeline, WindowSourceAdapter
from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    Identity,
    ObservationError,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.asr.coordinator import DualTrackASRCoordinator
from meeting_audio.asr.fake_backend import FakeASRBackend
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_contracts.models.transcript import TranscriptSegment
from packages.audio.tests.test_dual_track_vad_asr_integration import MockStreamingBackend


class CaptureBinding:
    def __init__(self, sr=16000):
        self.coordinator = SimpleNamespace(sample_rate=sr, next_expected_sample=0)
        self.calls = []
        self.closed = False
        self.fail = False

    async def feed(self, samples, first_sample_index):
        assert first_sample_index == self.coordinator.next_expected_sample
        self.calls.append((first_sample_index, samples.copy()))
        self.coordinator.next_expected_sample += len(samples)
        if self.fail:
            raise RuntimeError("injected after source acquisition")

    async def close(self):
        self.closed = True


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
@pytest.mark.parametrize("duration", [0, .5, 2, 2.000125, 5.125])
async def test_ring_slicer_to_native_suffix_is_bit_exact_at_eof(sr, duration):
    binding = CaptureBinding(sr)
    pipeline = FiveSPPipeline(binding)
    audio = np.random.default_rng(12).uniform(-.4, .4, int(sr*duration)).astype(np.float32)
    for start in range(0, len(audio), 317):
        await pipeline.feed(audio[start:start+317], first_sample_index=start)
    await pipeline.close()
    await pipeline.close()
    actual = np.concatenate([x for _, x in binding.calls]) if binding.calls else np.array([], np.float32)
    np.testing.assert_array_equal(actual, audio)
    assert pipeline.source.cursor == len(audio) == pipeline.received_samples
    assert pipeline.ring.available_samples == 0 and binding.closed
    assert pipeline.source.source_sha256 == hashlib.sha256(audio.astype('<f4').tobytes()).hexdigest()
    assert all(a[0]+len(a[1]) == b[0] for a, b in zip(binding.calls, binding.calls[1:]))


def window(audio, start, sr=16000):
    return AudioSlice(audio.copy(), sr, start*1000//sr, (start+len(audio))*1000//sr)


@pytest.mark.asyncio
async def test_duplicate_conflicting_overlap_gap_and_reordering_are_explicit():
    audio = np.random.default_rng(4).uniform(-.5, .5, 80000).astype(np.float32)
    binding = CaptureBinding()
    adapter = WindowSourceAdapter(binding)
    first = window(audio[:32000], 0)
    assert await adapter.accept(first, start_sample=0, window_id=0)
    assert not await adapter.accept(first, start_sample=0, window_id=0)
    assert len(binding.calls) == 1
    with pytest.raises(ValueError):
        await adapter.accept(window(audio[40000:72000], 40000), start_sample=40000, window_id=1)
    second = window(audio[24000:56000], 24000)
    damaged = second.samples.copy()
    damaged[5] += .01
    with pytest.raises(ValueError, match="overlap"):
        await adapter.accept(replace(second, samples=damaged), start_sample=24000, window_id=1)
    with pytest.raises(ValueError):
        await adapter.accept(second, start_sample=24000, window_id=2)
    assert await adapter.accept(second, start_sample=24000, window_id=1)
    with pytest.raises(ValueError):
        await adapter.accept(first, start_sample=0, window_id=0)
    assert len(binding.calls) == 2 and len(binding.calls[1][1]) == 24000


@pytest.mark.asyncio
async def test_wrong_rate_padding_input_cursor_and_overflow_never_advance_native():
    binding = CaptureBinding()
    config = PipelineConfig(ring_buffer_duration_s=2.1)
    pipeline = FiveSPPipeline(binding, config)
    with pytest.raises(ValueError):
        await pipeline.feed(np.zeros(10, np.float32), first_sample_index=1)
    with pytest.raises(ValueError):
        await pipeline.feed(np.array([np.nan], np.float32), first_sample_index=0)
    with pytest.raises(RuntimeGateError, match="admission"):
        await pipeline.feed(np.zeros(config.ring_buffer_samples+1, np.float32), first_sample_index=0)
    assert pipeline.received_samples == pipeline.ring.write_pointer == 0
    a = WindowSourceAdapter(binding)
    with pytest.raises(ValueError):
        await a.accept(AudioSlice(np.zeros(32000, np.float32), 8000, 0, 2000),
                       start_sample=0, window_id=0)
    with pytest.raises(ValueError):
        await a.accept(AudioSlice(np.zeros(32000, np.float32), 16000, 0, 1000),
                       start_sample=0, window_id=0)
    assert not binding.calls


@pytest.mark.asyncio
async def test_mutated_producer_failure_latches_window_and_retains_ring():
    binding = CaptureBinding()
    binding.fail = True
    pipeline = FiveSPPipeline(binding)
    with pytest.raises(RuntimeError, match="injected"):
        await pipeline.feed(np.zeros(32000, np.float32), first_sample_index=0)
    assert pipeline.ring.read_pointer == 0 and pipeline.ring.available_samples == 32000
    with pytest.raises(RuntimeGateError):
        await pipeline.feed(np.zeros(1, np.float32), first_sample_index=32000)
    with pytest.raises(RuntimeGateError):
        await pipeline.close()
    assert len(binding.calls) == 1


def native_path(sr=16000, words=False, text="Xin chào, đây là toàn bộ câu.", offline=None):
    coordinator = DualTrackASRCoordinator(MockStreamingBackend(),
        offline or FakeASRBackend(default_text=text, with_words=words), sample_rate=sr,
        session_id="f1-fixture", async_offline=False)
    config = PipelineConfig(sample_rate=sr)
    router = ResultTranscriptRouter(ReconciliationFSM("f1-fixture", config))
    bridge = CompletedSegmentBridge(router, PyannoteDiarizer())
    output = []

    async def sink(payload):
        output.append(payload.model_dump(mode="json"))

    return FiveSPPipeline(CoordinatorBinding(coordinator, bridge, sink), config), output


def speech(sr=16000):
    t = np.arange(int(sr*3.125))/sr
    x = np.zeros(len(t), np.float32)
    active = (t >= .7) & (t < 2.5)
    x[active] = (.12*sum(np.sin(2*np.pi*120*k*t[active])/k for k in range(1, 12))).astype(np.float32)
    return x


@pytest.mark.asyncio
@pytest.mark.parametrize('owner', ['ring', 'producer'])
async def test_foreign_owner_mutation_is_not_hidden_at_eof(owner):
    binding = CaptureBinding()
    pipeline = FiveSPPipeline(binding)
    if owner == 'ring':
        pipeline.ring.write(np.zeros(10, np.float32))
    else:
        binding.coordinator.next_expected_sample = 10
    with pytest.raises(RuntimeGateError, match='outside'):
        await pipeline.close()
    assert not binding.closed


@pytest.mark.asyncio
async def test_backend_error_is_preserved_as_error_not_reported_as_silence():
    class FailedS02(FakeASRBackend):
        def transcribe(self, request):
            raise RuntimeError('fixture S02 backend failure')

    pipeline, output = native_path(offline=FailedS02())
    await pipeline.feed(speech(), first_sample_index=0)
    await pipeline.close()
    assert pipeline.binding.last_producer_error is not None
    assert 'fixture S02 backend failure' in pipeline.binding.last_producer_error.error
    assert not output


@pytest.mark.asyncio
@pytest.mark.parametrize("sr,words", [(8000, False), (16000, False), (16000, True)])
async def test_packaged_native_coordinator_full_text_to_real_fsm_and_serializer(sr, words):
    pipeline, output = native_path(sr, words)
    audio = speech(sr)
    await pipeline.feed(audio, first_sample_index=0)
    await pipeline.close()
    assert output and pipeline.window_trace[-1]["tail"]
    final = [TranscriptSegment.model_validate(p) for p in output if p['is_final']]
    assert final and all(p.text == "Xin chào, đây là toàn bộ câu." for p in final)
    assert len({(p['segment_id'], p['revision']) for p in output}) == len(output)
    latest = {}
    for p in output:
        if p['segment_id'] in latest:
            assert p['revision'] > latest[p['segment_id']]['revision']
            assert p['sequence'] == latest[p['segment_id']]['sequence']
        latest[p['segment_id']] = p
    assert all(p['is_final'] for p in latest.values())
    history = pipeline.binding.bridge.router.fsm._reliable_state.history
    assert history and all((o.result.words is not None) == words for o in history.values())
    events = pipeline.binding.coordinator.get_events()
    for event in events:
        result = event.partial_result or event.final_result
        if result is not None and result.total_source_samples:
            start = result.start_sample
            end = getattr(result, 'next_sample_index', getattr(result, 'end_sample', start))
            normalized = normalize_asr_result(result, coordinates=Coordinates.CROP_RELATIVE,
                crop=CropBounds(start/sr, end/sr))
            assert normalized.valid and normalized.original_text == event.text


@pytest.mark.asyncio
async def test_known_zero_and_empty_completed_output_remain_valid_without_invented_words():
    for audio, text in [(np.zeros(48000, np.float32), 'unused'), (speech(), '')]:
        pipeline, output = native_path(text=text)
        await pipeline.feed(audio, first_sample_index=0)
        await pipeline.close()
        assert output == []


@pytest.mark.asyncio
async def test_completed_duplicate_and_revision_use_original_identity_and_reject_conflicts():
    pipeline, output = native_path()
    await pipeline.feed(speech(), first_sample_index=0)
    await pipeline.close()
    # Use an independent open router to test legal pre-EOF correction, not mutate a closed source.
    events = [e for e in pipeline.binding.coordinator.get_events() if e.projected_result is not None]
    event = events[0]
    segment = pipeline.binding.coordinator.get_utterance(event.utterance_id).segment_audio
    router = ResultTranscriptRouter(ReconciliationFSM("revision"))
    bridge = CompletedSegmentBridge(router, PyannoteDiarizer())
    identity = Identity("revision", 0, "utterance:0", 0, 0, 0)
    await bridge.accept_completed(segment, event.projected_result, identity)
    count = len(router.pending_output)
    await bridge.accept_completed(segment, event.projected_result, identity)
    assert len(router.pending_output) == count
    changed = replace(event.projected_result, text='Nội dung sửa đúng revision.')
    with pytest.raises(ObservationError):
        await bridge.accept_completed(segment, changed, identity)
    await bridge.accept_completed(segment, changed, replace(identity, revision=1))
    await bridge.flush()
    assert router.pending_output[-1].text == changed.text
    assert router.pending_output[-1].is_final
    assert router.pending_output[-1].speaker_id is None
