"""Connected FastAPI attachment + real coordinator/VAD/projector, fake acoustic models."""

import asyncio
import importlib
import importlib.util
import os
import threading
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from meeting_api.main import create_app
from meeting_api.settings import Settings
from meeting_audio.application._coordinator_binding import RuntimeGateError
from meeting_audio.application._observation_reliability import ObservationError
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_contracts.models.transcript import TranscriptSegment


@pytest.fixture
def external(monkeypatch):
    root = os.environ.get("MIA_VAD_ASR_SOURCE_ROOT")
    if not root:
        pytest.skip("set MIA_VAD_ASR_SOURCE_ROOT to execute real coordinator integration")
    monkeypatch.syspath_prepend(root)
    spec = importlib.util.spec_from_file_location("phase3_external_fakes", Path(root) /
                                                "tests/test_dual_track_vad_asr_integration.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def waveform(sr):
    rng = np.random.default_rng(42)
    t = np.arange(sr*3)/sr
    x = (rng.standard_normal(t.size)*.002).astype(np.float32)
    active = (t >= .7) & (t < 1.8)
    voiced = sum(np.sin(2*np.pi*120*k*t)/k for k in range(1, 15))
    x[active] += (.1*voiced[active]).astype(np.float32)
    return x


class Client:
    def __init__(self):
        from types import SimpleNamespace
        self.state = SimpleNamespace(transcript_meetings={'room'})
        self.messages = []
        self.fail = False

    async def send_json(self, message):
        if self.fail:
            raise RuntimeError("send injected")
        self.messages.append(message)


class Turns:
    def __init__(self):
        self.calls = self.resets = 0
        self.multiple = False

    def reset_session(self):
        self.resets += 1

    async def diarize_turns(self, audio_slice):
        self.calls += 1
        if self.multiple:
            start, end = audio_slice.start_ms, audio_slice.end_ms
            mid = (start+end)//2
            return [SpeakerTurn(start, mid, "A"), SpeakerTurn(mid, end, "B")]
        return [SpeakerTurn(audio_slice.start_ms, audio_slice.end_ms, "A")]


def attach(external, sr=16000, mode="untimed", producer_options=None, **kwargs):
    app = create_app(Settings(_env_file=None, completed_audio_enabled=True))
    backend = importlib.import_module("ASR.fake_backend").FakeASRBackend(
        default_text="  xin chào!\n", with_words=mode == "timed")
    if mode == "mixed":
        c = importlib.import_module("ASR.contracts")
        backend.set_response(0, c.ASRResult(0, "xin chào", words=(
            c.WordResult("xin", .1, .2, None), c.WordResult("chào", None, None, None))))
    producer = external.DualTrackASRCoordinator(external.MockStreamingBackend(), backend,
                                                sample_rate=sr, session_id="room",
                                                **(producer_options or {}))
    client, diarizer = Client(), Turns()
    app.state.rooms.rooms["room"].append(client)
    binding = app.state.attach_completed_audio("room", producer, diarizer, **kwargs)
    return app, producer, binding, client, diarizer


def completed_event(producer):
    return next(e for e in producer.get_events() if e.event_type.value == "offline_final")


def test_m1_startup_default_has_no_audio_attachment_or_session():
    app = create_app(Settings(_env_file=None, completed_audio_enabled=False))
    assert not hasattr(app.state, "attach_completed_audio")
    assert app.state.completed_audio_sessions == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
@pytest.mark.parametrize("mode", ["untimed", "timed", "mixed"])
async def test_m2_real_producer_listener_application_broadcast_and_schema(external, sr, mode):
    app, producer, binding, client, diarizer = attach(external, sr, mode)
    outsider = Client()
    outsider.state.transcript_meetings.clear()
    app.state.rooms.rooms['room'].append(outsider)
    await binding.feed(waveform(sr))
    await binding.flush()
    assert outsider.messages == []
    assert binding.notifications > 0
    assert client.messages and all(m["type"] == "transcript" for m in client.messages)
    validated = [TranscriptSegment.model_validate(m["segment"]) for m in client.messages]
    assert validated[-1].is_final
    assert validated[-1].text == ("xin chào" if mode == "mixed" else "  xin chào!\n")
    assert all(p.speaker_id is None for p in validated)  # Default S1 threshold is still 3.
    assert len({(p.segment_id, p.revision) for p in validated}) == len(validated)
    assert diarizer.calls == 1
    event = completed_event(producer)
    normalized = binding.bridge.router.fsm._reliable_state.history[(0, "utterance:0")].result
    if event.projected_result.words:
        assert [w.session_start_s for w in normalized.words] == [
            w.start_s for w in event.projected_result.words]
    count = len(client.messages)
    await binding.flush()
    await binding.close()
    await binding.close()
    assert len(client.messages) == count and binding._closed
    assert app.state.completed_audio_sessions["room"] is binding


@pytest.mark.asyncio
async def test_m1_duplicate_and_revised_real_events_keep_identity(external):
    _, producer, binding, client, diarizer = attach(external)
    await binding.feed(waveform(16000))
    original = completed_event(producer)
    first = client.messages[-1]["segment"]
    producer._record_and_dispatch_event(original)
    await binding.resume()
    assert len(client.messages) == 1 and diarizer.calls == 1
    revised = replace(original, revision=original.revision+1, text="corrected full text",
                       projected_result=replace(original.projected_result, text="corrected full text"))
    producer._record_and_dispatch_event(revised)
    await binding.resume()
    second = client.messages[-1]["segment"]
    assert second["segment_id"] == first["segment_id"]
    assert second["revision"] == first["revision"]+1
    assert second["text"] == "corrected full text"
    assert len(binding.bridge.router.fsm._reliable_state.contents[(0, 0)].evidence) == 1
    await binding.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("stale", [False, True])
async def test_m1_conflict_and_stale_event_are_retained_explicitly(external, stale):
    _, producer, binding, client, diarizer = attach(external)
    await binding.feed(waveform(16000))
    event = completed_event(producer)
    bad = replace(event, revision=event.revision-1) if stale else replace(
        event, text="conflict", projected_result=replace(event.projected_result, text="conflict"))
    producer._record_and_dispatch_event(bad)
    with pytest.raises(ObservationError):
        await binding.resume()
    assert len(client.messages) == 1 and binding._queue
    assert binding.pending_audio_bytes > 0 and diarizer.calls == 1
    producer.close()  # Explicitly blocked fixture; do not silently drop the retained event.


@pytest.mark.asyncio
async def test_m3_serialization_failure_retains_crop_and_reuses_diarizer(external):
    _, producer, binding, client, diarizer = attach(external)
    router = binding.bridge.router
    router.serializer = lambda snapshot: (_ for _ in ()).throw(RuntimeError("serialize injected"))
    with pytest.raises(RuntimeError, match="serialize injected"):
        await binding.feed(waveform(16000))
    retained = binding.pending_audio_bytes
    assert retained > 0 and not client.messages and router.fsm._sequence_counter == 0
    router.serializer = to_transcript_segment
    await binding.resume()
    assert diarizer.calls == 1 and client.messages[0]["segment"]["revision"] == 1
    assert binding.pending_audio_bytes == 0
    await binding.close()


@pytest.mark.asyncio
async def test_m3_broadcast_failure_keeps_exact_payload_until_ack(external):
    _, producer, binding, client, diarizer = attach(external)
    client.fail = True
    with pytest.raises(RuntimeError, match="send injected"):
        await binding.feed(waveform(16000))
    expected = binding.bridge.router.pending_output[0]
    client.fail = False
    await binding.resume()
    assert client.messages[0]["segment"] == expected.model_dump(mode="json")
    assert not binding.bridge.router.pending_output and diarizer.calls == 1
    await binding.close()


@pytest.mark.asyncio
async def test_m3_listener_exception_recovers_from_real_producer_log(external):
    _, producer, binding, client, _ = attach(external)
    producer.set_event_listener(lambda event: (_ for _ in ()).throw(RuntimeError("listener injected")))
    await binding.feed(waveform(16000))
    assert binding.notifications == 0 and client.messages
    await binding.close()


@pytest.mark.asyncio
async def test_m3_no_recipient_retains_output_for_later_reconnect(external):
    app, producer, binding, client, _ = attach(external)
    app.state.rooms.rooms["room"].clear()
    with pytest.raises(RuntimeError, match="no room recipients"):
        await binding.feed(waveform(16000))
    assert binding.bridge.router.pending_output
    app.state.rooms.rooms["room"].append(client)
    await binding.resume()
    assert len(client.messages) == 1
    await binding.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_m3_resync_finalizes_pre_gap_then_new_epoch_and_reset(external, sr):
    _, producer, binding, client, _ = attach(external, sr)
    await binding.feed(waveform(sr)[:int(sr*1.5)])
    assert not client.messages
    await binding.resync(3*sr)
    assert client.messages[-1]["segment"]["is_final"] and binding.epoch == 1
    first = client.messages[-1]["segment"]
    await binding.feed(waveform(sr), first_sample_index=3*sr)
    await binding.flush()
    second = client.messages[-1]["segment"]
    assert second["start_ms"] >= 3000 and second["sequence"] > first["sequence"]
    await binding.reset()
    assert binding.epoch == 2
    await binding.feed(waveform(sr), first_sample_index=0)
    assert client.messages[-1]["segment"]["sequence"] > second["sequence"]
    await binding.close()


@pytest.mark.asyncio
async def test_m3_cancelled_producer_retains_original_audio_and_resumes_once(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    started, release = threading.Event(), threading.Event()
    original, calls = producer.feed_audio, []

    def delayed(*args, **kwargs):
        calls.append(1)
        started.set()
        assert release.wait(5)
        return original(*args, **kwargs)

    monkeypatch.setattr(producer, "feed_audio", delayed)
    task = asyncio.create_task(binding.feed(waveform(16000)))
    assert await asyncio.to_thread(started.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert binding.pending_audio_bytes == 3*16000*4
    release.set()
    await binding.resume()
    assert calls == [1] and client.messages and binding.pending_audio_bytes == 0
    await binding.close()


@pytest.mark.asyncio
async def test_m3_cancelled_delivery_retains_stable_payload(external):
    _, producer, binding, client, _ = attach(external)
    started, release = asyncio.Event(), asyncio.Event()
    original = binding.sink

    async def waiting(payload):
        started.set()
        await release.wait()
        await original(payload)

    binding.sink = waiting
    task = asyncio.create_task(binding.feed(waveform(16000)))
    await asyncio.wait_for(started.wait(), 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    expected = binding.bridge.router.pending_output[0]
    binding.sink = original
    await binding.resume()
    assert client.messages[0]["segment"] == expected.model_dump(mode="json")
    await binding.close()


@pytest.mark.asyncio
async def test_m3_crop_capacity_fails_explicitly_without_losing_producer_audio(external):
    _, producer, binding, client, _ = attach(external, byte_limit=100)
    # Bypass input admission solely to inject an oversized completed crop.
    producer.feed_audio(waveform(16000))
    with pytest.raises(RuntimeGateError, match="crop exceeds"):
        await binding.resume()
    assert producer.get_utterance(0).segment_audio.waveform.nbytes > 100
    assert not client.messages
    producer.close()


@pytest.mark.asyncio
async def test_m4_multiple_turns_remain_unknown_without_model_alignment_evidence(external):
    _, producer, binding, client, diarizer = attach(external, mode="timed")
    diarizer.multiple = True
    await binding.feed(waveform(16000))
    assert client.messages[0]["segment"]["text"] == "  xin chào!\n"
    assert client.messages[0]["segment"]["speaker_id"] is None
    await binding.close()


def test_m2_real_websocket_receives_opt_in_transcript_envelope(external):
    app, producer, binding, _, _ = attach(external)
    app.state.rooms.rooms["room"].clear()
    with TestClient(app) as client:
        with client.websocket_connect("/api/ws/room") as socket:
            assert socket.receive_json()["type"] == "room-size"
            # Trusted server state supplied by this test’s authenticated operator fixture.
            app.state.rooms.rooms["room"][0].state.transcript_meetings = {"room"}
            client.portal.call(binding.feed, waveform(16000))
            message = socket.receive_json()
            assert message["type"] == "transcript"
            assert TranscriptSegment.model_validate(message["segment"]).text == "  xin chào!\n"
            client.portal.call(binding.close)
            assert socket.receive_json()["segment"]["is_final"]


@pytest.mark.asyncio
async def test_m3_partial_broadcast_retry_does_not_resend_to_successful_recipient(external):
    app, producer, binding, first, _ = attach(external)
    second = Client()
    second.fail = True
    app.state.rooms.rooms["room"].append(second)
    with pytest.raises(RuntimeError):
        await binding.feed(waveform(16000))
    assert len(first.messages) == 1 and not second.messages
    second.fail = False
    await binding.resume()
    assert len(first.messages) == len(second.messages) == 1
    await binding.close()


@pytest.mark.asyncio
async def test_m3_tail_serializer_failure_retries_without_audio_refeed(external):
    _, producer, binding, client, diarizer = attach(external)
    await binding.feed(waveform(16000)[:24000])
    binding.bridge.router.serializer = lambda snapshot: (_ for _ in ()).throw(RuntimeError("tail"))
    with pytest.raises(RuntimeError, match="tail"):
        await binding.flush()
    assert binding.pending_audio_bytes > 0 and not client.messages
    binding.bridge.router.serializer = to_transcript_segment
    await binding.resume()
    await binding.flush()
    assert client.messages[-1]["segment"]["is_final"] and diarizer.calls == 1
    await binding.close()


@pytest.mark.asyncio
async def test_m3_resync_delivery_retry_does_not_run_producer_transition_twice(external):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(waveform(16000)[:24000])
    client.fail = True
    with pytest.raises(RuntimeError):
        await binding.resync(48000)
    ids = [r.utterance_id for r in producer.get_all_utterances()]
    assert binding.epoch == 0 and binding._transition == ("resync", 48000)
    client.fail = False
    await binding.resync(48000)
    assert [r.utterance_id for r in producer.get_all_utterances()] == ids
    assert binding.epoch == 1 and client.messages[-1]["segment"]["is_final"]
    await binding.close()


@pytest.mark.asyncio
async def test_m3_empty_completed_is_not_an_error_or_fake_transcript(external):
    _, producer, binding, client, diarizer = attach(external)
    producer._offline_service.backend._default_text = ""
    await binding.feed(waveform(16000))
    assert binding.last_status == "empty_completed" and not client.messages
    assert diarizer.calls == 1
    await binding.close()


@pytest.mark.asyncio
async def test_m3_inference_error_is_visible_and_source_crop_retained(external):
    _, producer, binding, client, _ = attach(external)
    def fail(request):
        raise RuntimeError("offline inference injected")
    producer._offline_service.backend.transcribe = fail
    await binding.feed(waveform(16000))
    assert binding.last_producer_error is not None and not client.messages
    assert producer.get_utterance(0).segment_audio.waveform.size > 0
    await binding.close()


@pytest.mark.asyncio
async def test_m3_actual_async_completion_waits_for_source_order(external):
    _, producer, binding, client, _ = attach(external, producer_options={"async_offline": True})
    release, started = threading.Event(), threading.Event()
    original = producer._offline_service.backend.transcribe

    def held_first(request):
        if request.segment_audio.segment_id == 0:
            started.set()
            assert release.wait(5)
        return original(request)

    producer._offline_service.backend.transcribe = held_first
    await binding.feed(np.concatenate([waveform(16000)]*2))
    try:
        assert await asyncio.to_thread(started.wait, 3)
        assert not client.messages  # Later completion cannot pass its pending predecessor.
    finally:
        release.set()
    assert await asyncio.to_thread(producer.wait_for_offline, 3)
    await binding.resume()
    assert [m["segment"]["sequence"] for m in client.messages] == [1, 2]
    await binding.close()


@pytest.mark.asyncio
async def test_m3_application_history_capacity_is_explicit_and_retains_audio(external):
    _, producer, binding, client, _ = attach(external, history_limit=1)
    await binding.feed(waveform(16000))
    with pytest.raises(ObservationError, match="capacity"):
        await binding.feed(waveform(16000), first_sample_index=48000)
    assert binding.pending_audio_bytes > 0 and len(client.messages) == 1
    assert producer.get_utterance(1).segment_audio.waveform.size > 0
    producer.close()


@pytest.mark.asyncio
async def test_m3_overlapping_different_content_is_explicitly_retained(external):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(waveform(16000))
    event = completed_event(producer)
    source = producer.get_utterance(event.utterance_id)
    # Inject a producer identity error with exactly the same acoustic interval.
    duplicate_crop = replace(source.segment_audio, segment_id=99)
    record = replace(source, utterance_id=99, segment_id=99, segment_audio=duplicate_crop)
    producer._utterances[99] = record
    event = replace(event, utterance_id=99, segment_id=99,
                    projected_result=replace(event.projected_result, segment_id=99))
    producer._record_and_dispatch_event(event)
    with pytest.raises(ObservationError, match="overlapping"):
        await binding.resume()
    assert len(client.messages) == 1 and binding.pending_audio_bytes > 0
    producer.close()


@pytest.mark.asyncio
async def test_m3_lifespan_flushes_before_closing_real_producer(external):
    app, producer, binding, client, _ = attach(external)
    async with app.router.lifespan_context(app):
        await binding.feed(waveform(16000)[:24000])
        assert not client.messages
    assert binding._closed and client.messages[-1]["segment"]["is_final"]


@pytest.mark.asyncio
async def test_m3_producer_exception_keeps_original_input_and_forbids_replay(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    def mutate_then_fail(*args, **kwargs):
        raise RuntimeError("producer partially mutated")
    monkeypatch.setattr(producer, "feed_audio", mutate_then_fail)
    with pytest.raises(RuntimeGateError, match="input retained"):
        await binding.feed(waveform(16000))
    assert binding.pending_audio_bytes == 48000*4 and not client.messages
    with pytest.raises(RuntimeGateError, match="mutated"):
        await binding.resume()
    producer.close()


@pytest.mark.asyncio
async def test_m3_cancelled_diarizer_keeps_crop_and_requires_explicit_session_recovery(external):
    _, producer, binding, client, diarizer = attach(external)
    started = asyncio.Event()
    async def cancelled_turns(audio_slice):
        started.set()
        await asyncio.Event().wait()
    diarizer.diarize_turns = cancelled_turns
    task = asyncio.create_task(binding.feed(waveform(16000)))
    await asyncio.wait_for(started.wait(), 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert binding.pending_audio_bytes > 0 and not client.messages
    with pytest.raises(ObservationError, match="higher epoch"):
        await binding.resume()
    producer.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_m5_recorded_waveform_through_connected_application(external, sr):
    import soundfile as sf
    from scipy.signal import resample_poly

    path = Path(os.environ["MIA_VAD_ASR_SOURCE_ROOT"])/"test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000001.mp3"
    with sf.SoundFile(path) as recording:
        audio = recording.read(recording.samplerate*5, dtype="float32", always_2d=True).mean(axis=1)
        source_sr = recording.samplerate
    gcd = np.gcd(sr, source_sr)
    audio = resample_poly(audio, sr//gcd, source_sr//gcd).astype(np.float32)
    _, producer, binding, client, _ = attach(external, sr)
    for start in range(0, len(audio), 1600):
        await binding.feed(audio[start:start+1600])
    await binding.flush()
    assert client.messages and client.messages[-1]["segment"]["is_final"]
    assert all(m["segment"]["text"] == "  xin chào!\n" for m in client.messages)
    await binding.close()


@pytest.mark.asyncio
async def test_m1_rejects_second_binding_and_uncheckpointed_log_adoption(external):
    _, producer, binding, client, _ = attach(external)
    other = create_app(Settings(_env_file=None, completed_audio_enabled=True))
    with pytest.raises(ValueError, match="already has"):
        other.state.attach_completed_audio("room", producer, Turns())
    fresh = external.DualTrackASRCoordinator(external.MockStreamingBackend(),
        importlib.import_module("ASR.fake_backend").FakeASRBackend(), session_id="fresh")
    fresh.feed_audio(waveform(16000))
    with pytest.raises(ValueError, match="attach before"):
        other.state.attach_completed_audio("fresh", fresh, Turns())
    fresh.close()
    await binding.close()


@pytest.mark.asyncio
async def test_m3_cancelled_reset_retries_same_transition_once(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(waveform(16000))
    started, release, calls = threading.Event(), threading.Event(), []
    original = producer.reset
    def delayed_reset():
        calls.append(1)
        started.set()
        assert release.wait(5)
        original()
    monkeypatch.setattr(producer, "reset", delayed_reset)
    task = asyncio.create_task(binding.reset())
    assert await asyncio.to_thread(started.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    release.set()
    await binding.reset()
    assert calls == [1] and binding.epoch == 1
    await binding.close()


@pytest.mark.asyncio
async def test_m3_async_producer_resync_flushes_without_callback_lock_inversion(external):
    _, producer, binding, client, _ = attach(external, producer_options={"async_offline": True})
    await binding.feed(waveform(16000))
    await asyncio.wait_for(binding.resync(48000), 5)
    assert binding.epoch == 1 and client.messages[-1]["segment"]["is_final"]
    await binding.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("index", [True, 0.0, -1, 48000])
async def test_m3_bad_source_index_rejected_before_producer_mutation(external, index):
    _, producer, binding, client, _ = attach(external)
    with pytest.raises(ValueError, match="source index"):
        await binding.feed(waveform(16000), first_sample_index=index)
    assert producer.next_expected_sample == 0 and binding._producer_error is None
    assert binding.pending_audio_bytes == 0 and not client.messages
    await binding.close()
