"""Controlled-vector F2.2 diagnostics; never load a model or use real speech."""

import numpy as np
import pytest

from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from scripts.diarization_interview import score
from scripts.speaker_cache_diagnosis import (
    classify_window,
    distribution,
    pair_analysis,
    project,
    replay,
    spaced_indices,
    speaker_metrics,
)


def reference(a, b, speaker="A", line=1):
    return dict(start_s=a, end_s=b, speaker_id=speaker, line=line)


def windows(starts, *, duration=2000):
    return [
        dict(
            start_ms=t,
            end_ms=t + duration,
            present=True,
            confidence=1,
            speech_duration_ms=1500,
            full_window=True,
            purity="clean_A",
            owner_lines=[1],
        )
        for t in starts
    ]


def test_unknown_support_is_not_silence_or_a_clean_speaker():
    row = classify_window(0, 2, [reference(0, 1)])
    assert row["purity"] == "uncertain"
    assert row["A_s"] == row["unannotated_s"] == 1


def test_two_disjoint_people_in_one_window_are_mixed_not_overlap():
    row = classify_window(0, 2, [reference(0, 1), reference(1, 2, "B", 2)])
    assert row["purity"] == "mixed" and row["overlap_s"] == 0
    assert row["unannotated_s"] == 0


def test_declared_overlap_and_short_turn_stay_explicit():
    row = classify_window(152, 154, [reference(152, 154, "B"), reference(153.09, 153.16, "A", 2)])
    assert row["purity"] == "mixed" and row["overlap_s"] == pytest.approx(0.07)
    assert row["short_rows"] == [2]


def test_clean_means_exclusive_full_coverage():
    row = classify_window(3, 5, [reference(3, 6, "B")])
    assert row["purity"] == "clean_B" and row["owner_lines"] == [1]


def test_spaced_subset_never_counts_overlapping_windows_as_independent():
    rows = windows([0, 250, 1000, 2000, 2250, 4000])
    assert spaced_indices(rows) == [0, 3, 5]


@pytest.mark.parametrize("mode", ["baseline", "freeze", "disjoint_update"])
def test_registry_a_b_a_returns_and_ambiguity(mode):
    rows = windows([0, 2000, 4000, 6000])
    vectors = np.array([[1, 0], [0, 1], [1, 0], [1, 1]], np.float32)
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    results, trace, states = replay(rows, vectors, mode)
    assert [r.speaker_id for r in results] == ["speaker-01", "speaker-02", "speaker-01", None]
    np.testing.assert_array_equal(states[-1], states[-2])
    assert trace[-1]["unknown"]


def test_repeated_overlapping_support_does_not_update_candidate_centroid_twice():
    rows = windows([0, 250, 250, 2000])
    vectors = np.array([[1, 0], [0.8, 0.6], [0.8, 0.6], [1, 0]], np.float32)
    _, baseline, before = replay(rows, vectors)
    _, candidate, after = replay(rows, vectors, "disjoint_update")
    assert baseline[1]["updated"] == ["speaker-01"]
    assert not candidate[1]["updated"] and not candidate[2]["updated"]
    np.testing.assert_array_equal(after[0], after[2])
    assert candidate[3]["updated"] == ["speaker-01"]
    assert not np.array_equal(before[1], after[1])


def test_disjoint_update_guard_does_not_solve_intrinsic_false_match():
    rows = windows([0, 2000])
    vectors = np.array([[1.0, 0.0], [0.8, 0.6]], np.float32)
    for mode in ("baseline", "freeze", "disjoint_update"):
        results, _, _ = replay(rows, vectors, mode)
        assert results[-1].speaker_id == "speaker-01"  # No false accuracy claim.


def test_reference_fields_cannot_influence_registry_or_centroids():
    rows = windows([0, 250, 2000])
    vectors = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 0.0]], np.float32)
    poisoned = [
        {**r, "purity": "mixed", "owner_lines": ["WRONG"], "A_s": 999, "B_s": 0} for r in rows
    ]
    for mode in ("baseline", "freeze", "disjoint_update"):
        first, _, a = replay(rows, vectors, mode)
        second, _, b = replay(poisoned, vectors, mode)
        assert first == second
        np.testing.assert_array_equal(a, b)


def test_new_replay_resets_session_identity_and_centroids():
    rows = windows([0])
    _, _, first = replay(rows, np.array([[1.0, 0.0]], np.float32))
    result, _, second = replay(rows, np.array([[0.0, 1.0]], np.float32))
    assert result[0].speaker_id == "speaker-01"
    assert not np.array_equal(first, second)


def test_greedy_ownership_and_centered_projection_are_different_not_new_embeddings():
    rows = windows([0, 1000])
    results = [SpeakerResult("one", 1), SpeakerResult("two", 1)]
    greedy = project(rows, results)
    center = project(rows, results, centered=True)
    assert greedy[0].end_ms == greedy[1].start_ms == 2000
    assert center[0].end_ms == center[1].start_ms == 1500
    assert center[0].start_ms == 0 and center[-1].end_ms == 3000


def test_centered_projection_keeps_an_empty_window_unknown():
    rows = windows([0, 250, 500])
    rows[1]["present"] = False
    results = [SpeakerResult("one", 1), SpeakerResult(None, 0), SpeakerResult("one", 1)]
    turns = project(rows, results, centered=True)
    assert turns[1].speaker_id is None and not turns[1].is_overlap


def test_pair_ranking_counts_pairs_not_independent_trials():
    rows = windows([0, 2000, 4000, 6000])
    rows[2]["purity"] = rows[3]["purity"] = "clean_B"
    vectors = np.array([[1, 0], [1, 0], [0, 1], [0, 1]], np.float32)
    result, pairs = pair_analysis(rows, vectors, [0, 1, 2, 3])
    assert result["pair_rank_auc"] == 1 and len(pairs) == 6
    assert result["pairs_share_windows"] and result["independent_trial_count_not_claimed"]
    assert result["distributions"]["AB"]["count"] == 4


def test_similarity_rank_ties_and_empty_distribution():
    rows = windows([0, 2000, 4000])
    rows[-1]["purity"] = "clean_B"
    result, _ = pair_analysis(rows, np.array([[1.0, 0.0]] * 3), [0, 1, 2])
    assert result["pair_rank_auc"] == 0.5
    assert distribution([]) == {"count": 0}


def test_speaker_specific_metrics_sum_to_original_scoring_convention():
    ref = [reference(0, 2), reference(1, 3, "B", 2)]
    turns = [SpeakerTurn(0, 3000, "one", 1)]
    scored = score(ref, turns)
    separate = speaker_metrics(ref, turns, scored)
    for key in ("correct_s", "incorrect_s", "unknown_s"):
        assert sum(r[key] for r in separate.values()) == pytest.approx(scored[key])


def test_unsupported_replay_mode_is_an_explicit_error():
    with pytest.raises(ValueError):
        replay(windows([0]), np.array([[1.0, 0.0]]), "oracle")
