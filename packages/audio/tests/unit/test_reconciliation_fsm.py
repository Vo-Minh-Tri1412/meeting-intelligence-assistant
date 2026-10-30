"""Unit tests for Anti-Flicker Reconciliation Finite State Machine.

Verifies:
- Initial tentative emission on new speech.
- Revision increments with constant sequence when active speaker continues.
- Speaker label jitter suppression (N=3 stability confirmation).
- Transition to FINALIZED on silence or speaker turn change.
- FlushOnMeetingClosure behavior ensuring tail segments receive is_final=True.
- merge_tokens() deduplication on overlap regions.
- Sequence monotonicity across segments.
"""


from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.segment_state import SegmentState
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _words(*specs: tuple[str, int, int]) -> list[WordResult]:
    """Shorthand: _words(("hello", 0, 300), ("world", 300, 600))."""
    return [WordResult(word=w, start_ms=s, end_ms=e) for w, s, e in specs]


def _speaker(sid: str, confidence: float = 1.0) -> SpeakerResult:
    return SpeakerResult(speaker_id=sid, confidence=confidence)


MEETING_ID = "meeting-001"


# ---------------------------------------------------------------------------
# Tests: Initial tentative emission
# ---------------------------------------------------------------------------

class TestTentativeEmission:
    """First speech input should produce a TENTATIVE segment."""

    def test_first_input_creates_tentative_segment(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        words = _words(("xin", 0, 200), ("chào", 200, 500))
        speaker = _speaker("speaker-A")

        segment = fsm.process(words=words, speaker=speaker)

        assert segment is not None
        assert segment.state == SegmentState.TENTATIVE
        assert segment.text == "xin chào"
        assert segment.speaker_id == "speaker-A"
        assert segment.sequence == 1
        assert segment.revision == 1
        assert segment.is_final is False

    def test_empty_words_produce_no_segment(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        segment = fsm.process(words=[], speaker=_speaker("speaker-A"))
        assert segment is None

    def test_tentative_has_correct_timestamps(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        words = _words(("hello", 100, 400))
        segment = fsm.process(words=words, speaker=_speaker("speaker-A"))

        assert segment is not None
        assert segment.start_ms == 100
        assert segment.end_ms == 400


# ---------------------------------------------------------------------------
# Tests: Revision increments (same speaker continues)
# ---------------------------------------------------------------------------

class TestRevisionIncrements:
    """Continued speech from same speaker should increment revision, not sequence."""

    def test_second_input_increments_revision(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        words1 = _words(("xin", 0, 200), ("chào", 200, 500))
        words2 = _words(("xin", 0, 200), ("chào", 200, 500), ("mọi", 500, 800))
        speaker = _speaker("speaker-A")

        seg1 = fsm.process(words=words1, speaker=speaker)
        seg2 = fsm.process(words=words2, speaker=speaker)

        assert seg1 is not None
        assert seg2 is not None
        assert seg2.sequence == seg1.sequence  # same segment
        assert seg2.revision == 2
        assert seg2.text == "xin chào mọi"
        assert seg2.state == SegmentState.INTERIM

    def test_multiple_revisions_increment_monotonically(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker = _speaker("speaker-A")

        fsm.process(words=_words(("a", 0, 100)), speaker=speaker)
        seg2 = fsm.process(words=_words(("a", 0, 100), ("b", 100, 200)), speaker=speaker)
        seg3 = fsm.process(words=_words(("a", 0, 100), ("b", 100, 200), ("c", 200, 300)), speaker=speaker)

        assert seg2 is not None
        assert seg3 is not None
        assert seg2.revision == 2
        assert seg3.revision == 3

    def test_revision_keeps_sequence_constant(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker = _speaker("speaker-A")
        seg1 = fsm.process(words=_words(("a", 0, 100)), speaker=speaker)

        for i in range(5):
            seg = fsm.process(
                words=_words(("a", 0, 100), (f"w{i}", 100 * (i + 1), 100 * (i + 2))),
                speaker=speaker,
            )
            assert seg is not None
            assert seg.sequence == seg1.sequence


# ---------------------------------------------------------------------------
# Tests: Speaker label jitter suppression (N=3)
# ---------------------------------------------------------------------------

class TestSpeakerJitterSuppression:
    """Speaker changes should only be confirmed after N consecutive identical labels."""

    def test_single_different_speaker_does_not_finalize(self) -> None:
        """A single jitter in speaker label should not trigger a new segment."""
        config = PipelineConfig(stability_threshold=3)
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=config)
        speaker_a = _speaker("speaker-A")
        speaker_b = _speaker("speaker-B")

        fsm.process(words=_words(("a", 0, 100)), speaker=speaker_a)
        # One jitter to speaker-B
        seg = fsm.process(words=_words(("a", 0, 100), ("b", 100, 200)), speaker=speaker_b)

        assert seg is not None
        # Should still be the same segment (jitter suppressed), speaker_id remains A
        assert seg.speaker_id == "speaker-A"

    def test_stable_speaker_change_after_n_consecutive(self) -> None:
        """After N=3 consecutive different speaker labels, finalize old + start new."""
        config = PipelineConfig(stability_threshold=3)
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=config)
        speaker_a = _speaker("speaker-A")
        speaker_b = _speaker("speaker-B")

        fsm.process(words=_words(("a", 0, 100)), speaker=speaker_a)

        # 3 consecutive speaker-B labels → confirmed speaker change
        fsm.process(words=_words(("a", 0, 100), ("b", 100, 200)), speaker=speaker_b)
        fsm.process(words=_words(("a", 0, 100), ("b", 100, 200), ("c", 200, 300)), speaker=speaker_b)
        seg = fsm.process(
            words=_words(("a", 0, 100), ("b", 100, 200), ("c", 200, 300), ("d", 300, 400)),
            speaker=speaker_b,
        )

        # The returned segment should now be for the new speaker
        assert seg is not None
        assert seg.speaker_id == "speaker-B"
        assert seg.sequence == 2  # new segment

    def test_jitter_resets_stability_counter(self) -> None:
        """Interleaved speaker labels reset the stability counter."""
        config = PipelineConfig(stability_threshold=3)
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=config)
        speaker_a = _speaker("speaker-A")
        speaker_b = _speaker("speaker-B")

        fsm.process(words=_words(("a", 0, 100)), speaker=speaker_a)

        # 2 consecutive B, then back to A (reset), then 2 more B
        fsm.process(words=_words(("b", 100, 200)), speaker=speaker_b)
        fsm.process(words=_words(("c", 200, 300)), speaker=speaker_b)
        fsm.process(words=_words(("d", 300, 400)), speaker=speaker_a)  # reset!
        fsm.process(words=_words(("e", 400, 500)), speaker=speaker_b)
        seg = fsm.process(words=_words(("f", 500, 600)), speaker=speaker_b)

        # Only 2 consecutive B after reset — should not change
        assert seg is not None
        assert seg.speaker_id == "speaker-A"


# ---------------------------------------------------------------------------
# Tests: Transition to FINALIZED on silence
# ---------------------------------------------------------------------------

class TestFinalizationOnSilence:
    """Empty words (silence) should finalize the current segment."""

    def test_silence_finalizes_active_segment(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")

        fsm.process(words=_words(("hello", 0, 300)), speaker=speaker_a)
        finalized = fsm.process(words=[], speaker=speaker_a)

        assert finalized is not None
        assert finalized.state == SegmentState.FINALIZED
        assert finalized.is_final is True
        assert finalized.text == "hello"

    def test_silence_after_silence_returns_none(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")

        fsm.process(words=_words(("hello", 0, 300)), speaker=speaker_a)
        fsm.process(words=[], speaker=speaker_a)  # finalize
        result = fsm.process(words=[], speaker=speaker_a)  # nothing active
        assert result is None

    def test_new_speech_after_silence_starts_new_sequence(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")

        fsm.process(words=_words(("hello", 0, 300)), speaker=speaker_a)
        fsm.process(words=[], speaker=speaker_a)  # finalize seq 1
        seg = fsm.process(words=_words(("world", 500, 800)), speaker=speaker_a)

        assert seg is not None
        assert seg.sequence == 2
        assert seg.revision == 1
        assert seg.state == SegmentState.TENTATIVE


# ---------------------------------------------------------------------------
# Tests: FlushOnMeetingClosure
# ---------------------------------------------------------------------------

class TestFlushOnMeetingClosure:
    """Meeting closure should flush all pending segments as FINALIZED."""

    def test_flush_finalizes_active_segment(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        fsm.process(words=_words(("hello", 0, 300)), speaker=_speaker("speaker-A"))

        flushed = fsm.flush_on_meeting_closure()

        assert flushed is not None
        assert flushed.state == SegmentState.FINALIZED
        assert flushed.is_final is True
        assert flushed.text == "hello"

    def test_flush_with_no_active_segment_returns_none(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        assert fsm.flush_on_meeting_closure() is None

    def test_flush_after_finalized_returns_none(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        fsm.process(words=_words(("hello", 0, 300)), speaker=_speaker("speaker-A"))
        fsm.process(words=[], speaker=_speaker("speaker-A"))  # already finalized via silence

        assert fsm.flush_on_meeting_closure() is None

    def test_double_flush_returns_none(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        fsm.process(words=_words(("hello", 0, 300)), speaker=_speaker("speaker-A"))
        fsm.flush_on_meeting_closure()  # first flush
        assert fsm.flush_on_meeting_closure() is None


# ---------------------------------------------------------------------------
# Tests: merge_tokens deduplication
# ---------------------------------------------------------------------------

class TestMergeTokens:
    """merge_tokens should deduplicate overlapping words from sliding windows."""

    def test_merge_non_overlapping(self) -> None:
        existing = _words(("hello", 0, 300))
        incoming = _words(("world", 500, 800))
        merged = ReconciliationFSM.merge_tokens(existing, incoming)
        assert len(merged) == 2
        assert merged[0].word == "hello"
        assert merged[1].word == "world"

    def test_merge_exact_overlap_deduplicates(self) -> None:
        existing = _words(("hello", 0, 300), ("world", 300, 600))
        incoming = _words(("world", 300, 600), ("foo", 600, 900))
        merged = ReconciliationFSM.merge_tokens(existing, incoming)
        assert len(merged) == 3
        assert [w.word for w in merged] == ["hello", "world", "foo"]

    def test_merge_temporal_overlap_deduplicates(self) -> None:
        """Words overlapping in time should be deduplicated."""
        existing = _words(("hello", 0, 300), ("world", 280, 600))
        incoming = _words(("world", 290, 610), ("foo", 600, 900))
        merged = ReconciliationFSM.merge_tokens(existing, incoming)
        assert len(merged) == 3
        assert [w.word for w in merged] == ["hello", "world", "foo"]

    def test_merge_empty_existing(self) -> None:
        incoming = _words(("hello", 0, 300))
        merged = ReconciliationFSM.merge_tokens([], incoming)
        assert len(merged) == 1
        assert merged[0].word == "hello"

    def test_merge_empty_incoming(self) -> None:
        existing = _words(("hello", 0, 300))
        merged = ReconciliationFSM.merge_tokens(existing, [])
        assert len(merged) == 1
        assert merged[0].word == "hello"

    def test_merge_out_of_order_tokens_sorts_chronologically(self) -> None:
        """F-05: an incoming word earlier than existing ones is placed in time order."""
        existing = _words(("first", 0, 200), ("third", 600, 800))
        incoming = _words(("second", 250, 500))
        merged = ReconciliationFSM.merge_tokens(existing, incoming)
        assert [w.word for w in merged] == ["first", "second", "third"]
        assert [w.start_ms for w in merged] == [0, 250, 600]

    def test_merge_retains_identical_word_at_non_overlapping_timestamp(self) -> None:
        """F-05: a genuinely repeated word (different time) is not a duplicate."""
        existing = _words(("ok", 100, 200), ("nhé", 200, 350))
        incoming = _words(("nhé", 200, 350), ("ok", 400, 550))
        merged = ReconciliationFSM.merge_tokens(existing, incoming)
        assert [w.word for w in merged] == ["ok", "nhé", "ok"]

    def test_segment_bounds_handle_unsorted_and_nested_word_intervals(self) -> None:
        """F-05: segment bounds are min start / max end regardless of input order."""
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        words = _words(("sau", 500, 700), ("dài", 100, 900), ("ngắn", 200, 400))
        snap = fsm.process(words=words, speaker=_speaker("speaker-A"))
        assert snap is not None
        assert snap.start_ms == 100
        assert snap.end_ms == 900
        assert snap.text == "dài ngắn sau"

    def test_interim_update_with_earlier_word_keeps_valid_bounds(self) -> None:
        """F-05: a late-arriving earlier word must not break start/end of the segment."""
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker = _speaker("speaker-A")
        fsm.process(words=_words(("b", 300, 500)), speaker=speaker)
        snap = fsm.process(words=_words(("a", 100, 250)), speaker=speaker)
        assert snap is not None
        assert snap.text == "a b"
        assert snap.start_ms == 100
        assert snap.end_ms == 500


# ---------------------------------------------------------------------------
# Tests: Sequence monotonicity
# ---------------------------------------------------------------------------

class TestSequenceMonotonicity:
    """Sequence numbers must increase monotonically across finalized segments."""

    def test_sequence_increases_across_segments(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")

        # Segment 1
        fsm.process(words=_words(("a", 0, 100)), speaker=speaker_a)
        seg1_final = fsm.process(words=[], speaker=speaker_a)

        # Segment 2
        fsm.process(words=_words(("b", 200, 300)), speaker=speaker_a)
        seg2_final = fsm.process(words=[], speaker=speaker_a)

        # Segment 3
        fsm.process(words=_words(("c", 400, 500)), speaker=speaker_a)
        seg3_final = fsm.process(words=[], speaker=speaker_a)

        assert seg1_final is not None and seg2_final is not None and seg3_final is not None
        assert seg1_final.sequence == 1
        assert seg2_final.sequence == 2
        assert seg3_final.sequence == 3

    def test_segment_id_contains_meeting_and_sequence(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        seg = fsm.process(words=_words(("a", 0, 100)), speaker=_speaker("speaker-A"))
        assert seg is not None
        assert MEETING_ID in seg.segment_id


# ---------------------------------------------------------------------------
# Tests: Multi-event emission (process_all)
# ---------------------------------------------------------------------------

class TestProcessAllEmission:
    """process_all must surface every snapshot a window produces, in order."""

    def _confirm_speaker_change(self, fsm: ReconciliationFSM) -> list:
        """Feed A once, then B until the N=3 threshold confirms the turn."""
        speaker_a = _speaker("speaker-A")
        speaker_b = _speaker("speaker-B")
        fsm.process_all(words=_words(("a", 0, 100)), speaker=speaker_a)
        fsm.process_all(words=_words(("b", 100, 200)), speaker=speaker_b)
        fsm.process_all(words=_words(("c", 200, 300)), speaker=speaker_b)
        return fsm.process_all(words=_words(("d", 300, 400)), speaker=speaker_b)

    def test_speaker_change_emits_finalized_old_then_new(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=PipelineConfig(stability_threshold=3))

        events = self._confirm_speaker_change(fsm)

        assert len(events) == 2
        finalized, started = events
        assert finalized.is_final is True
        assert finalized.sequence == 1
        assert finalized.speaker_id == "speaker-A"
        assert started.is_final is False
        assert started.sequence == 2
        assert started.speaker_id == "speaker-B"

    def test_process_returns_last_event_for_backward_compatibility(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=PipelineConfig(stability_threshold=3))
        speaker_b = _speaker("speaker-B")
        fsm.process(words=_words(("a", 0, 100)), speaker=_speaker("speaker-A"))
        fsm.process(words=_words(("b", 100, 200)), speaker=speaker_b)
        fsm.process(words=_words(("c", 200, 300)), speaker=speaker_b)

        seg = fsm.process(words=_words(("d", 300, 400)), speaker=speaker_b)

        assert seg is not None
        assert seg.sequence == 2

    def test_silence_with_nothing_active_emits_nothing(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        assert fsm.process_all(words=[], speaker=_speaker("speaker-A")) == []


# ---------------------------------------------------------------------------
# Tests: Finalization is a new revision (transcript contract v0.1)
# ---------------------------------------------------------------------------

class TestFinalizationRevision:
    """A final version differs from the last interim, so it needs a higher revision."""

    def test_silence_finalization_bumps_revision(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")
        interim = fsm.process(words=_words(("hello", 0, 300)), speaker=speaker_a)

        finalized = fsm.process(words=[], speaker=speaker_a)

        assert interim is not None and finalized is not None
        assert finalized.segment_id == interim.segment_id
        assert finalized.revision == interim.revision + 1

    def test_flush_finalization_bumps_revision(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID)
        speaker_a = _speaker("speaker-A")
        fsm.process(words=_words(("a", 0, 100)), speaker=speaker_a)
        interim = fsm.process(words=_words(("b", 100, 200)), speaker=speaker_a)

        flushed = fsm.flush_on_meeting_closure()

        assert interim is not None and flushed is not None
        assert flushed.revision == interim.revision + 1


# ---------------------------------------------------------------------------
# Tests: Overlap words are not duplicated across a speaker turn
# ---------------------------------------------------------------------------

class TestCommittedWordsNotDuplicated:
    """Overlap-region words already finalized must not reappear in the next segment."""

    def test_new_segment_drops_words_already_finalized(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=PipelineConfig(stability_threshold=1))
        fsm.process(words=_words(("a", 0, 100), ("b", 100, 200)), speaker=_speaker("speaker-A"))

        # Next window overlaps: "b" is repeated, "c" is new, and the speaker turns.
        events = fsm.process_all(
            words=_words(("b", 100, 200), ("c", 200, 300)), speaker=_speaker("speaker-B")
        )

        finalized, started = events
        assert finalized.text == "a b"
        assert started.text == "c"
        assert started.start_ms == 200

    def test_turn_window_with_only_committed_words_starts_nothing(self) -> None:
        fsm = ReconciliationFSM(meeting_id=MEETING_ID, config=PipelineConfig(stability_threshold=1))
        fsm.process(words=_words(("a", 0, 100)), speaker=_speaker("speaker-A"))

        events = fsm.process_all(words=_words(("a", 0, 100)), speaker=_speaker("speaker-B"))

        assert len(events) == 1
        assert events[0].is_final is True
        assert fsm.flush_on_meeting_closure() is None
