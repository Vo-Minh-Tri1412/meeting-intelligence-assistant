"""Forced cuts preserve speech and are independent of input packet size."""

import numpy as np
import pytest

from meeting_audio.vad.state_machine import StateMachineConfig, VADStateMachine


@pytest.mark.parametrize("packet_frames", [1, 37, 500])
def test_long_speech_prefers_a_quiet_cut_and_keeps_the_voiced_tail(packet_frames):
    state = VADStateMachine(
        hop_seconds=0.01,
        config=StateMachineConfig(max_speech_ms=1000, split_search_ms=200),
    )
    scores = np.full(192, 0.9)
    scores[89:92] = 0.15  # A brief dip that the normal hangover would keep.
    emitted = []
    for start in range(0, len(scores), packet_frames):
        emitted.extend(state.process_scores(scores[start : start + packet_frames]).segments)
    assert len(emitted) == 2  # Both cuts are delivered before EOF.
    emitted.extend(state.flush())
    np.testing.assert_allclose(emitted, [(0, 0.89), (0.89, 1.89), (1.89, 1.92)])
    assert state.flush() == []


def test_short_gap_merge_and_eof_cannot_rejoin_a_forced_boundary():
    state = VADStateMachine(
        hop_seconds=0.01,
        config=StateMachineConfig(hangover_ms=0, max_speech_ms=1000),
    )
    scores = np.r_[np.full(60, 0.9), np.zeros(5), np.full(135, 0.9)]
    spans = state.process_scores(scores).segments + state.flush()
    np.testing.assert_allclose(spans, [(0, 1), (1, 2)])


def test_soft_cut_does_not_change_a_span_that_ends_below_the_cap():
    state = VADStateMachine(
        hop_seconds=0.01,
        config=StateMachineConfig(max_speech_ms=1000, split_search_ms=200),
    )
    scores = np.full(98, 0.9)
    scores[89:92] = 0.15
    assert state.process_scores(scores).segments == []
    np.testing.assert_allclose(state.flush(), [(0, 0.98)])


def test_onset_crossing_a_pending_spans_cap_keeps_all_voiced_frames():
    state = VADStateMachine(
        hop_seconds=0.01,
        config=StateMachineConfig(hangover_ms=0, max_speech_ms=1000),
    )
    scores = np.r_[np.full(96, 0.9), np.zeros(3), np.full(50, 0.9)]
    spans = state.process_scores(scores).segments + state.flush()
    np.testing.assert_allclose(spans, [(0, 0.96), (0.99, 1.49)])
