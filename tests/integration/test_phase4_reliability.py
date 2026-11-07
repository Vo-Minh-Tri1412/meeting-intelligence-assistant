"""Phase 4 actual connected application lifecycle; deterministic acoustic backends."""

import asyncio
import gc
import importlib.util
import threading
import weakref
from dataclasses import replace
from pathlib import Path

import pytest

from meeting_api._audio_integration import release_completed_audio
from meeting_audio.application._coordinator_binding import RuntimeGateError
from meeting_audio.application._observation_reliability import ObservationError
from meeting_audio.application.transcript_serializer import to_transcript_segment

spec = importlib.util.spec_from_file_location("phase4_app_helpers", Path(__file__).with_name(
    "test_phase3_application_audio.py"))
helpers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helpers)
external = helpers.external


def attach(external, **kwargs):
    return helpers.attach(external, producer_lifecycle=True, retained_closed=2,
                          history_limit=8, **kwargs)


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
async def test_a_proven_no_refinement_closure_finalizes_without_eof(external, sr):
    _, producer, binding, client, _ = helpers.attach(external, sr, producer_lifecycle=True,
                                                    retained_closed=2, history_limit=8)
    await binding.feed(helpers.waveform(sr))
    assert [m["segment"]["is_final"] for m in client.messages] == [False, True]
    assert [m["segment"]["revision"] for m in client.messages] == [1, 2]
    assert producer.has_refinement is False
    await binding.close()


@pytest.mark.asyncio
async def test_a_real_late_promotion_stays_legal_and_blocks_unproved_closure(external):
    refinement = helpers.importlib.import_module("ASR.fake_backend").FakeASRBackend(
        default_text="approved refinement", with_words=False)
    _, producer, binding, client, _ = attach(external,
        producer_options={"refinement_service": refinement})
    await binding.feed(helpers.waveform(16000))
    assert await asyncio.to_thread(producer.wait_for_refinements, 3)
    original = client.messages[0]["segment"]
    record = producer.get_utterance(0)
    expected = record.effective_revision_id
    producer.promote_refinement(0, expected, "explicit test approval")
    await binding.resume()
    revised = client.messages[-1]["segment"]
    assert revised["segment_id"] == original["segment_id"]
    assert revised["revision"] == original["revision"]+1
    assert revised["text"] == "approved refinement" and not revised["is_final"]
    count = len(client.messages)
    producer.promote_refinement(0, expected, "explicit test approval")
    await binding.resume()
    assert len(client.messages) == count
    with pytest.raises(RuntimeGateError, match="legally promoted"):
        await binding.flush()
    cursor = producer.next_expected_sample
    with pytest.raises(RuntimeGateError, match="revision closure"):
        await binding.resync(cursor)
    assert producer.next_expected_sample == cursor
    assert not any(m["segment"]["is_final"] for m in client.messages)
    producer.close()


@pytest.mark.asyncio
async def test_a_revision_violating_closed_source_contract_is_explicit(external):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(helpers.waveform(16000))
    event = helpers.completed_event(producer)
    producer._record_and_dispatch_event(replace(event, revision=event.revision+1))
    with pytest.raises(ObservationError, match="finalized"):
        await binding.resume()
    assert len(client.messages) == 2 and binding.pending_audio_bytes > 0
    producer.close()


@pytest.mark.asyncio
async def test_b_1024_sequential_vad_units_bound_actual_application_state(external):
    _, producer, binding, client, _ = attach(external)
    audio = helpers.waveform(16000)
    finals = []
    for i in range(1024):
        await binding.feed(audio, first_sample_index=i*len(audio))
        finals.extend(m["segment"] for m in client.messages if m["segment"]["is_final"])
        client.messages.clear()  # Recipient owns its transcript history, not the server pipeline.
        assert len(producer.get_all_utterances()) <= 3
        state = binding.bridge.router.fsm._reliable_state
        assert len(state.contents) <= 2 and len(state.history) <= 2
        assert len(producer.handoff_buffer._emitted_segments) <= 2
        assert binding.pending_audio_bytes == 0 and not binding.bridge.router.pending_output
    assert [s["sequence"] for s in finals] == list(range(1, 1025))
    assert len({s["segment_id"] for s in finals}) == 1024
    assert all(s["revision"] == 2 and s["text"] == "  xin chào!\n" for s in finals)
    assert binding._retired_source >= 1021
    await binding.close()


@pytest.mark.asyncio
async def test_b_retired_replay_never_recreates_segment_or_audio(external):
    _, producer, binding, client, _ = attach(external)
    audio = helpers.waveform(16000)
    await binding.feed(audio)
    old = helpers.completed_event(producer)
    for i in range(1, 6):
        await binding.feed(audio, first_sample_index=i*len(audio))
    count = len(client.messages)
    producer._record_and_dispatch_event(old)
    with pytest.raises(ObservationError, match="retired"):
        await binding.resume()
    assert len(client.messages) == count and producer.get_utterance(0) is None
    producer.close()


@pytest.mark.asyncio
async def test_b_explicit_release_reclaims_attachment_and_prevents_identity_reuse(external):
    app, producer, binding, client, _ = attach(external)
    await binding.feed(helpers.waveform(16000))
    reference = weakref.ref(binding)
    await release_completed_audio(app, "room")
    assert app.state.completed_audio_sessions == {} and "room" in app.state.retired_completed_rooms
    await release_completed_audio(app, "room")
    with pytest.raises(ValueError, match="retired"):
        app.state.attach_completed_audio("room", producer, helpers.Turns())
    del binding
    gc.collect()
    assert reference() is None


@pytest.mark.asyncio
async def test_b_release_never_drops_undelivered_output(external):
    app, producer, binding, client, _ = attach(external)
    client.fail = True
    with pytest.raises(RuntimeError):
        await binding.feed(helpers.waveform(16000))
    with pytest.raises(RuntimeError):
        await release_completed_audio(app, "room")
    assert "room" in app.state.completed_audio_sessions and binding.bridge.router.pending_output
    client.fail = False
    await release_completed_audio(app, "room")


@pytest.mark.asyncio
async def test_d_diarizer_recovery_replaces_epoch_once_without_producer_replay(external):
    _, producer, binding, client, diarizer = attach(external)
    calls = []
    original = diarizer.diarize_turns
    async def once(audio_slice):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("diarizer mutated")
        return await original(audio_slice)
    diarizer.diarize_turns = once
    with pytest.raises(RuntimeError, match="mutated"):
        await binding.feed(helpers.waveform(16000))
    cursor = producer.next_expected_sample
    assert binding.pending_audio_bytes > 0 and not client.messages
    assert await binding.recover_diarizer("recover-1") == ("recover-1", 0, 1)
    assert producer.next_expected_sample == cursor and len(calls) == 2
    count = len(client.messages)
    assert await binding.recover_diarizer("recover-1") == ("recover-1", 0, 1)
    assert len(client.messages) == count and client.messages[-1]["segment"]["is_final"]
    assert diarizer.resets == 2
    await binding.close()


@pytest.mark.asyncio
async def test_d_uncertain_producer_exposes_original_input_but_forbids_auto_mapping(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    def fail(*args, **kwargs):
        args[0][:] = 0  # Backend mutation cannot destroy retained original acquisition.
        raise RuntimeError("partial producer mutation")
    monkeypatch.setattr(producer, "feed_audio", fail)
    audio = helpers.waveform(16000)
    with pytest.raises(RuntimeGateError):
        await binding.feed(audio)
    snapshot = binding.recovery_snapshot()
    helpers.np.testing.assert_array_equal(snapshot["input"], audio)
    assert snapshot["input_origin"] == ("room", 0, 0, len(audio))
    with pytest.raises(RuntimeGateError, match="manual"):
        await binding.recover_diarizer("unsafe")
    assert not client.messages
    producer.close()


@pytest.mark.asyncio
async def test_e_eof_delivery_retry_does_not_repeat_producer_flush(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(helpers.waveform(16000)[:24000])
    original, calls = producer.flush, []
    def counted():
        calls.append(1)
        return original()
    monkeypatch.setattr(producer, "flush", counted)
    client.fail = True
    with pytest.raises(RuntimeError):
        await binding.flush()
    assert calls == [1] and binding.bridge.router.pending_output
    client.fail = False
    await binding.flush()
    await binding.flush()
    assert calls == [1] and client.messages[-1]["segment"]["is_final"]
    await binding.close()


@pytest.mark.asyncio
async def test_e_cancelled_producer_flush_has_one_checkpointed_operation(external, monkeypatch):
    _, producer, binding, client, _ = attach(external)
    await binding.feed(helpers.waveform(16000)[:24000])
    started, release, calls = threading.Event(), threading.Event(), []
    original = producer.flush
    def held():
        calls.append(1)
        started.set()
        assert release.wait(5)
        return original()
    monkeypatch.setattr(producer, "flush", held)
    task = asyncio.create_task(binding.flush())
    assert await asyncio.to_thread(started.wait, 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    release.set()
    await binding.flush()
    assert calls == [1] and client.messages[-1]["segment"]["is_final"]
    await binding.close()


@pytest.mark.asyncio
async def test_e_finalization_serializer_retry_keeps_same_id_and_revision(external):
    _, producer, binding, client, diarizer = attach(external)
    router = binding.bridge.router
    def fail_final(snapshot):
        if snapshot.is_final:
            raise RuntimeError("finalize serialization")
        return to_transcript_segment(snapshot)
    router.serializer = fail_final
    with pytest.raises(RuntimeError):
        await binding.feed(helpers.waveform(16000))
    assert binding.pending_audio_bytes > 0
    router.serializer = to_transcript_segment
    await binding.resume()
    assert [m["segment"]["revision"] for m in client.messages] == [1, 2]
    assert diarizer.calls == 1
    await binding.close()


@pytest.mark.asyncio
async def test_e_async_resync_preflush_retry_is_checkpointed(external, monkeypatch):
    _, producer, binding, client, _ = attach(external, producer_options={"async_offline": True})
    await binding.feed(helpers.waveform(16000)[:24000])
    original, calls = producer.flush, []
    def counted():
        calls.append(1)
        return original()
    monkeypatch.setattr(producer, "flush", counted)
    client.fail = True
    with pytest.raises(RuntimeError):
        await binding.resync(48000)
    assert len(calls) == 1 and binding._resync_preflush == (48000, "downstream")
    client.fail = False
    await binding.resync(48000)
    # Existing resync calls its own now-empty flush once; the failed preflush
    # operation was not repeated and no offline crop was transcribed twice.
    assert len(calls) == 2
    assert len(producer.offline_service.backend.recorded_requests) == 1
    assert binding.epoch == 1 and client.messages[-1]["segment"]["is_final"]
    await binding.close()


@pytest.mark.asyncio
async def test_b_active_handoff_pressure_preserves_unfinalized_audio(external):
    _, producer, binding, client, _ = attach(external, byte_limit=200000)
    retained = helpers.np.zeros(60000, dtype=helpers.np.float32)
    producer.handoff_buffer._buffer_chunks.append(retained)  # Active-buffer pressure injection.
    with pytest.raises(RuntimeGateError, match="retention"):
        await binding.feed(helpers.waveform(16000))
    assert producer.next_expected_sample == 0 and not client.messages
    assert producer.handoff_buffer._buffer_chunks[0] is retained
    producer.close()
