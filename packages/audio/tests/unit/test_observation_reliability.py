"""Phase 2 deterministic contract/fault injection; no acoustic accuracy claims."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace as Record

import numpy as np
import pytest

from meeting_audio.application._asr_normalization import (
    Coordinates,
    CropBounds,
    Provenance,
    normalize_asr_result,
)
from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    Identity,
    Observation,
    ObservationError,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.speaker_turn import SpeakerTurn


def router(threshold=3, limit=256):
    return ResultTranscriptRouter(ReconciliationFSM("meeting", PipelineConfig(
        stability_threshold=threshold)), history_limit=limit)


def word(text, start, end):
    return Record(text=text, start_s=start, end_s=end, confidence=None)


def observation(*, text="  Xin chào!\n", words=None, spans=None, provenance=None,
                ordinal=0, source=None, revision=0, epoch=0, content=0,
                turns=(), final=False, start=100, end=900, support=(0, 10000)):
    result = normalize_asr_result(
        Record(text=text, words=words, segment_id=content, backend_name="fixture"),
        coordinates=Coordinates.SESSION_ABSOLUTE, crop=CropBounds(0, 10),
        text_spans=spans, provenance=provenance,
    )
    return Observation(Identity("meeting", epoch, source or f"src-{ordinal}", ordinal,
                                revision, content), result, start, end, *support,
                       tuple(turns), final)


def aba(**kwargs):
    return observation(text="A B A", words=[word("A", .1, .2), word("B", .3, .4),
                                          word("A", .5, .6)],
                       spans=[(0, 1), (2, 3), (4, 5)],
                       provenance=[Provenance.MODEL] * 3,
                       turns=(SpeakerTurn(100, 200, "A"), SpeakerTurn(300, 400, "B"),
                              SpeakerTurn(500, 600, "A")), **kwargs)


def test_m1_exact_duplicate_has_no_mutation_or_extra_output():
    r, item = router(), observation()
    first = r.accept(item)
    before = deepcopy(r.fsm.__dict__)
    assert r.accept(item) == ()
    assert r.fsm.__dict__ == before
    assert r.pending_output == first


def test_m1_conflicting_payload_is_explicit_and_atomic():
    r, item = router(), observation()
    r.accept(item)
    before = deepcopy(r.fsm.__dict__)
    with pytest.raises(ObservationError, match="conflicting"):
        r.accept(replace(item, final=True))
    assert r.fsm.__dict__ == before


def test_m1_new_revision_replaces_evidence_without_new_vote():
    r = router()
    item = observation(turns=[SpeakerTurn(0, 1000, "A")])
    r.accept(item)
    for rev in range(1, 8):
        assert r.accept(replace(item, identity=replace(item.identity, revision=rev))) == ()
    unit = r.fsm._reliable_state.contents[(0, 0)]
    assert len(unit.evidence) == 1
    assert unit.snapshots[0].speaker_id is None
    assert unit.snapshots[0].revision == 1


@pytest.mark.parametrize("change", [dict(ordinal=0, source="late"), dict(revision=0)])
def test_m1_out_of_order_and_stale_revision_rejected(change):
    r = router()
    r.accept(observation(ordinal=1, revision=1))
    with pytest.raises(ObservationError, match="stale|out-of-order"):
        r.accept(observation(ordinal=1, **change) if "ordinal" not in change
                 else observation(**change))


def test_m1_epoch_transition_finalizes_old_and_preserves_sequence():
    r = router()
    first = r.accept(observation())[0]
    emitted = r.accept(observation(epoch=1))
    assert emitted[0].segment_id == first.segment_id and emitted[0].is_final
    assert emitted[1].sequence == first.sequence + 1
    with pytest.raises(ObservationError):
        r.accept(observation(revision=1))


def test_m1_retired_identity_is_rejected_not_reapplied():
    r = router(limit=2)
    for i in range(3):
        r.accept(observation(ordinal=i, content=i, start=i*1000+100, end=i*1000+900,
                             final=True))
        r.deliver(lambda payload: None)
    assert len(r.fsm._reliable_state.history) == 2
    assert len(r.fsm._reliable_state.contents) == 2
    with pytest.raises(ObservationError, match="stale"):
        r.accept(observation())


def test_m1_active_capacity_explicit_failure_preserves_state():
    r = router(limit=1)
    r.accept(observation())
    before = deepcopy(r.fsm.__dict__)
    with pytest.raises(ObservationError, match="capacity"):
        r.accept(observation(ordinal=1, content=1, start=1100, end=1900))
    assert r.fsm.__dict__ == before


def test_m1_support_cannot_be_forged_as_disjoint_subset_of_crop():
    with pytest.raises(ObservationError, match="entire acquired crop"):
        observation(support=(0, 1000))


@pytest.mark.parametrize("words", [None, [word("Xin", None, None)],
                                  [word("Xin", .1, .2), word("chào", None, None)]])
def test_m2_untimed_and_mixed_full_text_reaches_public_segment(words):
    r, text = router(), "  Xin chào!\n"
    out = r.accept(observation(text=text, words=words))[0]
    assert out.text == text and out.start_ms == 100 and out.end_ms == 900
    assert out.speaker_id is None
    assert r.fsm._reliable_state.history[(0, "src-0")].result.original_text == text


def test_m2_malformed_timing_never_mutates_fsm():
    r = router()
    with pytest.raises(ObservationError, match="invalid normalized"):
        r.accept(observation(words=[word("Xin", None, .3)]))
    assert r.fsm._sequence_counter == 0 and not r.pending_output


def test_m2_empty_result_is_not_silence_or_finalization():
    r = router()
    r.accept(observation())
    assert r.accept(observation(text="", ordinal=1, final=True)) == ()
    assert not r.fsm._reliable_state.contents[(0, 0)].snapshots[0].is_final


def test_m2_projected_route_does_not_reproject_or_call_legacy_converter(monkeypatch):
    import meeting_audio.application.vad_handoff_bridge as legacy

    def forbidden(*args, **kwargs):
        raise AssertionError("legacy 120ms converter must not run")

    monkeypatch.setattr(legacy, "projected_words_to_word_results", forbidden)
    r = router(threshold=1)
    result = Record(text="Xin", words=[word("Xin", 10.2, 10.4)], segment_id=7,
                    backend_name="fixture", crop_start_time_s=10, crop_end_time_s=11)
    out = r.accept_projected(result, identity=Identity("meeting", 0, "s", 0, 0, 0),
                             start_ms=10100, end_ms=10900, support_start_ms=10000,
                             support_end_ms=11000)[0]
    normalized = r.fsm._reliable_state.history[(0, "s")].result
    assert normalized.words[0].session_start_s == 10.2
    assert normalized.words[0].confidence is None
    assert out.text == "Xin"


@pytest.mark.parametrize("provenance", [Provenance.ESTIMATED, Provenance.UNKNOWN])
def test_m2_estimated_or_unknown_alignment_does_not_split(provenance):
    r, item = router(threshold=1), aba()
    result = replace(item.result, words=tuple(replace(w, provenance=provenance)
                                              for w in item.result.words))
    out = r.accept(replace(item, result=result))
    assert len(out) == 1 and out[0].text == "A B A" and out[0].speaker_id is None


def test_m3_aba_split_preserves_exact_text_and_short_turn_bounds():
    r = router(threshold=1)
    out = r.accept(aba())
    assert [p.speaker_id for p in out] == ["A", "B", "A"]
    assert "".join(p.text for p in out) == "A B A"
    assert [(p.start_ms, p.end_ms) for p in out] == [(100, 200), (300, 400), (500, 600)]
    assert [p.sequence for p in out] == [1, 2, 3]


def test_m3_threshold_three_never_counts_three_runs_as_three_votes():
    r = router()
    out = r.accept(aba())
    assert len(out) == 3 and all(p.speaker_id is None for p in out)
    assert r.accept(aba()) == ()


def test_m3_overlapping_windows_do_not_confirm_speaker():
    r = router()
    for i in range(5):
        r.accept(observation(ordinal=i, turns=[SpeakerTurn(0, 1000, "A")]))
    unit = r.fsm._reliable_state.contents[(0, 0)]
    assert unit.snapshots[0].speaker_id is None and unit.snapshots[0].revision == 1


@pytest.mark.parametrize("turns", [(), (SpeakerTurn(0, 1000, None),),
                                  (SpeakerTurn(0, 1000, "A", is_overlap=True),),
                                  (SpeakerTurn(0, 1000, "A", confidence=0),)])
def test_m3_unknown_overlap_or_zero_confidence_preserves_text(turns):
    r = router(threshold=1)
    out = r.accept(observation(turns=turns))[0]
    assert out.speaker_id is None and out.text == "  Xin chào!\n"


def test_m3_correction_before_finalization_updates_same_id():
    r = router(threshold=1)
    first = r.accept(observation(turns=[SpeakerTurn(0, 1000, "A")]))[0]
    corrected = r.accept(observation(revision=1, turns=[SpeakerTurn(0, 1000, "B")]))[0]
    assert corrected.segment_id == first.segment_id and corrected.revision == first.revision+1
    assert corrected.speaker_id == "B"
    unknown = r.accept(observation(revision=2))[0]
    assert unknown.speaker_id is None and unknown.text == first.text


def test_m3_single_unit_text_correction_preserves_id_and_homogeneous_speaker():
    r = router(threshold=1)
    turns = [SpeakerTurn(0, 1000, "A")]
    first = r.accept(observation(text="short", turns=turns))[0]
    second = r.accept(observation(text="longer exact text", revision=1, turns=turns))[0]
    assert second.segment_id == first.segment_id and second.revision == 2
    assert second.text == "longer exact text" and second.speaker_id == "A"


def test_m3_late_alignment_does_not_split_published_unit():
    r = router(threshold=1)
    first = r.accept(observation(text="A B A"))[0]
    out = r.accept(aba(revision=1))
    assert len(out) <= 1
    unit = r.fsm._reliable_state.contents[(0, 0)]
    assert len(unit.snapshots) == 1 and unit.snapshots[0].segment_id == first.segment_id
    assert unit.snapshots[0].speaker_id is None


def test_m3_finalized_content_never_restructures():
    r = router(threshold=1)
    r.accept(observation(text="A B A", final=True))
    with pytest.raises(ObservationError, match="finalized"):
        r.accept(aba(revision=1))


def test_m3_ambiguous_overlapping_content_ids_are_rejected():
    r = router()
    r.accept(observation())
    with pytest.raises(ObservationError, match="same content identity"):
        r.accept(observation(ordinal=1, content=1))


def test_m4_serialization_failure_rolls_back_ledger_ids_and_revisions():
    r = router()
    before = deepcopy(r.fsm.__dict__)

    def fail(snapshot):
        raise RuntimeError("serialize injected")

    r.serializer = fail
    with pytest.raises(RuntimeError, match="serialize injected"):
        r.accept(observation())
    assert r.fsm.__dict__ == before and r.pending_output == ()
    r.serializer = to_transcript_segment
    out = r.accept(observation())[0]
    assert out.sequence == 1 and out.revision == 1


def test_m4_atomic_audio_callback_failure_keeps_candidate_uncommitted():
    r = router()
    def fail():
        raise RuntimeError("audio commit injected")
    with pytest.raises(RuntimeError, match="audio commit"):
        r.accept(observation(), commit_audio=fail)
    assert r.fsm._sequence_counter == 0 and r.pending_output == ()
    committed = []
    out = r.accept(observation(), commit_audio=lambda: committed.append(1))
    assert committed == [1] and out[0].sequence == 1
    assert r.accept(observation(), commit_audio=lambda: committed.append(2)) == ()
    assert committed == [1]


def test_m4_delivery_failure_retains_identical_payload_for_retry():
    r = router()
    expected = r.accept(observation())
    def fail(payload):
        raise RuntimeError("delivery injected")
    with pytest.raises(RuntimeError):
        r.deliver(fail)
    assert r.pending_output == expected
    received = []
    r.deliver(received.append)
    assert tuple(received) == expected and r.pending_output == ()


def test_m4_flush_failure_retry_and_repeated_flush_are_idempotent():
    r = router()
    first = r.accept(observation())[0]
    r.serializer = lambda snapshot: (_ for _ in ()).throw(RuntimeError("flush injected"))
    with pytest.raises(RuntimeError):
        r.flush()
    r.serializer = to_transcript_segment
    final = r.flush()[0]
    assert final.segment_id == first.segment_id and final.revision == first.revision+1 and final.is_final
    assert r.flush() == ()
    assert r.accept(observation()) == ()
    with pytest.raises(ObservationError, match="closed"):
        r.accept(observation(ordinal=1))


def test_m4_concurrent_identical_accept_has_one_commit():
    r, item = router(), observation()
    with ThreadPoolExecutor(max_workers=4) as pool:
        outputs = list(pool.map(r.accept, [item]*16))
    assert sum(len(out) for out in outputs) == 1
    assert len(r.pending_output) == 1


def test_m4_outbox_capacity_failure_is_atomic():
    r = router(limit=1)
    r.accept(observation(final=True))
    r.accept(observation(epoch=1, final=True))
    before = deepcopy(r.fsm.__dict__)
    with pytest.raises(ObservationError, match="outbox capacity"):
        r.accept(observation(epoch=2, final=True))
    assert r.fsm.__dict__ == before


class Diarizer:
    def __init__(self):
        self.calls = self.resets = 0
        self.fail = False

    def reset_session(self):
        self.resets += 1

    async def diarize_turns(self, audio_slice):
        self.calls += 1
        if self.fail:
            raise RuntimeError("diarizer mutated then failed")
        return [SpeakerTurn(audio_slice.start_ms, audio_slice.end_ms, "A")]


def completed():
    segment = Record(segment_id=1, speech_start_time_s=.1, speech_end_time_s=.9,
                     crop_start_time_s=0., crop_end_time_s=1., sample_rate=16000,
                     waveform=np.zeros(16000, dtype=np.float32))
    projected = Record(segment_id=1, text="Full untimed text", words=None,
                       backend_name="fixture", crop_start_time_s=0., crop_end_time_s=1.)
    return segment, projected, Identity("meeting", 0, "completed-1", 0, 0, 0)


@pytest.mark.asyncio
async def test_m4_completed_bridge_caches_diarizer_across_serializer_retry():
    r, diarizer = router(), Diarizer()
    bridge = CompletedSegmentBridge(r, diarizer)
    args = completed()
    r.serializer = lambda snapshot: (_ for _ in ()).throw(RuntimeError("injected"))
    with pytest.raises(RuntimeError):
        await bridge.accept_completed(*args)
    assert diarizer.calls == 1 and r.fsm._sequence_counter == 0
    r.serializer = to_transcript_segment
    out = await bridge.accept_completed(*args)
    assert out[0].text == "Full untimed text" and diarizer.calls == 1
    assert await bridge.accept_completed(*args) == () and diarizer.calls == 1
    assert len(await bridge.reset()) == 1
    assert await bridge.reset() == ()
    await bridge.accept_completed(args[0], args[1], replace(args[2], epoch=1))
    assert diarizer.resets == 2


@pytest.mark.asyncio
async def test_m4_diarizer_partial_failure_requires_explicit_new_epoch():
    r, diarizer = router(), Diarizer()
    bridge, args = CompletedSegmentBridge(r, diarizer), completed()
    diarizer.fail = True
    with pytest.raises(RuntimeError):
        await bridge.accept_completed(*args)
    with pytest.raises(ObservationError, match="higher epoch"):
        await bridge.accept_completed(*args)
    assert diarizer.calls == 1 and r.fsm._sequence_counter == 0
    diarizer.fail = False
    out = await bridge.accept_completed(args[0], args[1], replace(args[2], epoch=1))
    assert out and diarizer.resets == 2


@pytest.mark.asyncio
async def test_m4_completed_bridge_conflict_rejected_before_diarizer():
    r, diarizer = router(), Diarizer()
    bridge, args = CompletedSegmentBridge(r, diarizer), completed()
    await bridge.accept_completed(*args)
    args[1].text = "changed on same revision"
    with pytest.raises(ObservationError, match="conflicting"):
        await bridge.accept_completed(*args)
    assert diarizer.calls == 1


@pytest.mark.asyncio
async def test_m4_bad_diarizer_output_requires_new_epoch():
    class BadTurns(Diarizer):
        async def diarize_turns(self, audio_slice):
            self.calls += 1
            return [SpeakerTurn(0, 2000, "outside-crop")]

    r, diarizer = router(), BadTurns()
    bridge, args = CompletedSegmentBridge(r, diarizer), completed()
    with pytest.raises(ObservationError, match="support"):
        await bridge.accept_completed(*args)
    with pytest.raises(ObservationError, match="higher epoch"):
        await bridge.accept_completed(*args)
    assert diarizer.calls == 1 and r.fsm._sequence_counter == 0
