"""Experimental temporal support policy, fixed threshold 3; no model accuracy claim."""

from dataclasses import replace
from types import SimpleNamespace as Record

import pytest

from meeting_audio.application._asr_normalization import (
    Coordinates,
    CropBounds,
    normalize_asr_result,
)
from meeting_audio.application._observation_reliability import (
    Identity,
    Observation,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.domain.speaker_turn import SpeakerTurn


def item(i, speaker="A", *, epoch=0, left=None, overlap=False, final=True):
    left = i*2 if left is None else left
    result = normalize_asr_result(Record(text="Original text", words=None, segment_id=i,
                                        backend_name="fixture"),
        coordinates=Coordinates.SESSION_ABSOLUTE, crop=CropBounds(left, left+1))
    return Observation(Identity("speaker-test", epoch, str(i), i, 0, i), result,
        left*1000+100, left*1000+900, left*1000, (left+1)*1000,
        (SpeakerTurn(left*1000, (left+1)*1000, speaker, confidence=.9, is_overlap=overlap),), final)


def router(experimental=True):
    return ResultTranscriptRouter(ReconciliationFSM("speaker-test"),
                                   experimental_speakers=experimental)


def names(r, items):
    output = []
    for value in items:
        result = r.accept(value)
        output.append(result[-1].speaker_id)
        r.deliver(lambda payload: None)
    return output


@pytest.mark.parametrize("experimental", [False, True])
def test_c_threshold_three_compares_default_with_distinct_disjoint_content(experimental):
    r = router(experimental)
    observed = names(r, [item(i) for i in range(32)])
    assert sum(s is not None for s in observed) == (30 if experimental else 0)
    assert r.fsm._stability_threshold == 3


def test_c_duplicate_crop_with_different_ids_never_inflates_support():
    r = router()
    assert names(r, [item(i, left=0) for i in range(1)]) == [None]
    # Distinct content IDs with overlapping speech are rejected by the existing
    # observation contract; identity alone cannot prove independence.
    with pytest.raises(ValueError, match="overlapping"):
        r.accept(item(1, left=0))
    original = item(0, left=0)
    assert r.accept(original) == ()
    assert len(r.fsm._reliable_state.speaker_support) == 1


def test_c_padding_overlap_adds_no_vote_even_when_speech_intervals_are_disjoint():
    r = router()
    first = item(0, left=0)
    second = item(1, left=1)
    # Enlarge crop support while preserving speech bounds; normalization owns
    # exact crop coordinates, no narrower fabricated support is permitted.
    second = replace(second, result=replace(second.result, crop=CropBounds(0, 2)),
                     support_start_ms=0)
    third = replace(item(2, left=2), result=replace(item(2, left=2).result,
                    crop=CropBounds(0, 3)), support_start_ms=0)
    assert names(r, [first, second, third]) == [None, None, None]


def test_c_aba_requires_three_new_supports_after_each_observed_change():
    r = router()
    assert names(r, [item(i, speaker=s) for i, s in enumerate("AAABBBAAA")]) == [
        None, None, "e0:A", None, None, "e0:B", None, None, "e0:A"]


@pytest.mark.parametrize("overlap", [False, True])
def test_c_short_unknown_and_overlap_break_confirmation(overlap):
    r = router()
    values = [item(0), item(1), item(2, None if not overlap else "A", overlap=overlap), item(3)]
    assert names(r, values) == [None]*4


def test_c_tentative_revisions_are_not_closed_support_votes():
    r = router()
    first = item(0, final=False)
    r.accept(first)
    for revision in range(1, 8):
        revised = replace(first, identity=replace(first.identity, revision=revision))
        assert r.accept(revised) == ()
    assert not r.fsm._reliable_state.speaker_support
    r._finalize_content((0, 0))
    assert len(r.fsm._reliable_state.speaker_support) == 1
    assert names(r, [item(1), item(2)]) == [None, "e0:A"]


def test_c_registry_names_never_equate_across_epochs():
    r = router()
    assert names(r, [item(i) for i in range(3)])[-1] == "e0:A"
    assert names(r, [item(i, epoch=1) for i in range(3)]) == [None, None, "e1:A"]


def test_c_systematic_recognition_error_can_still_confirm_wrong_person():
    r = router()
    public = names(r, [item(i, "A") for i in range(8)])
    oracle = ["A"]*3+["B"]*5
    falsely_named = sum(s is not None and s != f"e0:{truth}" for s, truth in zip(public, oracle))
    assert falsely_named == 5  # Explicit adversarial limitation, not a claimed accuracy gain.
