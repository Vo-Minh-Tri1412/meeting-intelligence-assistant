"""Anti-Flicker Reconciliation Finite State Machine.

Manages the 3-state lifecycle of transcript segments:
    TENTATIVE → INTERIM → FINALIZED

Implements speaker label jitter suppression (N-consecutive stability threshold)
and token deduplication for overlapping sliding windows.

Reference: docs/W2-Concept/sections/audio_asr.tex — Algorithm 1.a
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.segment_state import SegmentState
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult


def _chronological(word: WordResult) -> tuple[int, int]:
    """Sort key placing words on the meeting timeline."""
    return (word.start_ms, word.end_ms)


@dataclass
class SegmentSnapshot:
    """Immutable snapshot of the current segment state emitted to consumers."""

    segment_id: str
    meeting_id: str
    sequence: int
    revision: int
    start_ms: int
    end_ms: int
    speaker_id: str | None
    text: str
    state: SegmentState
    is_final: bool


@dataclass
class _ActiveSegment:
    """Mutable internal state for the currently open segment."""

    segment_id: str
    sequence: int
    revision: int
    words: list[WordResult] = field(default_factory=list)
    speaker_id: str | None = None
    state: SegmentState = SegmentState.TENTATIVE

    @property
    def start_ms(self) -> int:
        return min(w.start_ms for w in self.words) if self.words else 0

    @property
    def end_ms(self) -> int:
        # Max, not last: a long word can enclose later-starting short words.
        return max(w.end_ms for w in self.words) if self.words else 0

    @property
    def text(self) -> str:
        return " ".join(w.word for w in self.words)


class ReconciliationFSM:
    """Anti-flicker reconciliation FSM with speaker jitter suppression.

    Parameters
    ----------
    meeting_id : str
        Unique meeting identifier for segment IDs.
    config : PipelineConfig | None
        Pipeline configuration (uses stability_threshold for jitter suppression).
    """

    def __init__(
        self,
        meeting_id: str,
        config: PipelineConfig | None = None,
    ) -> None:
        self._meeting_id = meeting_id
        self._config = config or PipelineConfig()
        self._stability_threshold = self._config.stability_threshold

        self._sequence_counter: int = 0
        self._active: _ActiveSegment | None = None
        # Words of the most recently finalized segment, used to drop
        # overlap-region repeats when the next segment starts.
        self._committed_words: list[WordResult] = []

        # Jitter suppression state
        self._pending_speaker: str | None = None
        self._stability_counter: int = 0

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def process(
        self,
        words: list[WordResult],
        speaker: SpeakerResult,
    ) -> SegmentSnapshot | None:
        """Process a window and return only its most recent snapshot.

        Kept for callers that need a single result. A confirmed speaker turn
        produces two snapshots (finalized old + new); use :meth:`process_all`
        to receive both.
        """
        events = self.process_all(words, speaker)
        return events[-1] if events else None

    def process_all(
        self,
        words: list[WordResult],
        speaker: SpeakerResult,
    ) -> list[SegmentSnapshot]:
        """Process a window's ASR + diarization results through the FSM.

        Word timestamps must be on the global meeting timeline so that
        overlapping windows can be deduplicated.

        Returns every snapshot the window produces, in emission order:
        empty for silence with no active segment, one snapshot for most
        windows, and two (finalized old segment, then new segment) on a
        confirmed speaker turn.
        """
        if getattr(self, "_reliable_state", None) is not None:
            raise ValueError("do not mix legacy calls with normalized observation lifecycle")
        # --- Silence detection ---
        if not words:
            finalized = self._handle_silence()
            return [finalized] if finalized is not None else []

        # --- No active segment → create TENTATIVE ---
        if self._active is None:
            started = self._start_new_segment(words, speaker.speaker_id)
            return [started] if started is not None else []

        # --- Speaker jitter suppression ---
        if self._check_speaker_change(speaker.speaker_id):
            finalized = self._finalize_active()
            started = self._start_new_segment(words, speaker.speaker_id)
            return [finalized] if started is None else [finalized, started]

        # --- Same speaker: update active segment (INTERIM) ---
        uncommitted_words = [
            w for w in words if not self._is_duplicate(w, self._committed_words)
        ]
        self._active.words = self.merge_tokens(self._active.words, uncommitted_words)
        self._active.revision += 1
        if self._active.state == SegmentState.TENTATIVE:
            self._active.state = SegmentState.INTERIM

        return [self._snapshot(self._active)]

    def flush_on_meeting_closure(self) -> SegmentSnapshot | None:
        """Flush any remaining active segment as FINALIZED on meeting end."""
        if self._active is None:
            return None
        return self._finalize_active()

    @staticmethod
    def merge_tokens(
        existing: list[WordResult],
        incoming: list[WordResult],
    ) -> list[WordResult]:
        """Merge two word lists, deduplicating temporally overlapping tokens.

        Words from `incoming` that overlap in time AND match the text of an
        existing word are considered duplicates and are dropped. The result is
        always ordered chronologically by ``(start_ms, end_ms)`` so segment
        bounds and serialized text stay correct even when adapters emit words
        out of order (audit F-05). A word repeated at a non-overlapping time is
        kept: it is speech, not a sliding-window duplicate.
        """
        merged: list[WordResult] = sorted(existing, key=_chronological)
        for word in sorted(incoming, key=_chronological):
            if not ReconciliationFSM._is_duplicate(word, merged):
                merged.append(word)
        return sorted(merged, key=_chronological)

    @staticmethod
    def _is_duplicate(word: WordResult, existing: list[WordResult]) -> bool:
        """A word duplicates an existing one if the text matches and the spans overlap."""
        return any(
            word.word == ex.word
            and (
                (word.start_ms < ex.end_ms and word.end_ms > ex.start_ms)
                or (word.start_ms == ex.start_ms and word.end_ms == ex.end_ms)
            )
            for ex in existing
        )

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _start_new_segment(
        self,
        words: list[WordResult],
        speaker_id: str | None,
    ) -> SegmentSnapshot | None:
        """Create a new TENTATIVE segment from words not already finalized.

        Overlapping windows repeat words from the previous window. Words that
        duplicate the last finalized segment are dropped; if nothing new
        remains, no segment is started and None is returned.
        """
        words = [w for w in words if not self._is_duplicate(w, self._committed_words)]
        words = self.merge_tokens([], words)
        if not words:
            return None

        self._sequence_counter += 1
        seg_id = f"{self._meeting_id}-seg-{self._sequence_counter}"

        self._active = _ActiveSegment(
            segment_id=seg_id,
            sequence=self._sequence_counter,
            revision=1,
            words=list(words),
            speaker_id=speaker_id,
            state=SegmentState.TENTATIVE,
        )

        # Reset jitter suppression
        self._pending_speaker = None
        self._stability_counter = 0

        return self._snapshot(self._active)

    def _handle_silence(self) -> SegmentSnapshot | None:
        """Finalize active segment on silence, or return None if nothing active."""
        if self._active is None:
            return None
        return self._finalize_active()

    def _finalize_active(self) -> SegmentSnapshot:
        """Transition active segment to FINALIZED and clear it."""
        assert self._active is not None
        self._active.state = SegmentState.FINALIZED
        # The final version differs from the last emitted one (is_final flips),
        # so the transcript contract requires a higher revision.
        self._active.revision += 1
        snapshot = self._snapshot(self._active, is_final=True)
        self._committed_words = list(self._active.words)
        self._active = None
        self._pending_speaker = None
        self._stability_counter = 0
        return snapshot

    def _check_speaker_change(self, new_speaker_id: str | None) -> bool:
        """Check if speaker has stably changed (N consecutive different labels).

        Returns True if the speaker change is confirmed (stability threshold met).
        """
        assert self._active is not None
        current_speaker = self._active.speaker_id

        if new_speaker_id == current_speaker:
            # Same speaker — reset any pending change
            self._pending_speaker = None
            self._stability_counter = 0
            return False

        # Different speaker
        if new_speaker_id == self._pending_speaker:
            self._stability_counter += 1
        else:
            self._pending_speaker = new_speaker_id
            self._stability_counter = 1

        return self._stability_counter >= self._stability_threshold

    def _snapshot(
        self,
        seg: _ActiveSegment,
        is_final: bool = False,
    ) -> SegmentSnapshot:
        """Create an immutable snapshot from mutable internal state."""
        return SegmentSnapshot(
            segment_id=seg.segment_id,
            meeting_id=self._meeting_id,
            sequence=seg.sequence,
            revision=seg.revision,
            start_ms=seg.start_ms,
            end_ms=seg.end_ms,
            speaker_id=seg.speaker_id,
            text=seg.text,
            state=SegmentState.FINALIZED if is_final else seg.state,
            is_final=is_final,
        )

    # Private normalized-result entry points; public timed-word API is unchanged.
    def _accept_reliable_observation(self, observation, limit):
        from meeting_audio.application._observation_reliability import apply_observation

        return apply_observation(self, observation, limit)

    def _allocate_reliable_segment(self, text, start, end):
        self._sequence_counter += 1
        return SegmentSnapshot(
            f"{self._meeting_id}-seg-{self._sequence_counter}", self._meeting_id,
            self._sequence_counter, 0, start, end, None, text,
            SegmentState.TENTATIVE, False,
        )

    def _revise_reliable_segment(self, snapshot, *, initial=False):
        return replace(snapshot, revision=snapshot.revision + 1,
                       state=SegmentState.TENTATIVE if initial else SegmentState.INTERIM)

    def _finish_reliable_unit(self, unit):
        output = []
        for i, snapshot in enumerate(unit.snapshots):
            if not snapshot.is_final:
                final = replace(snapshot, revision=snapshot.revision + 1,
                                is_final=True, state=SegmentState.FINALIZED)
                unit.snapshots[i] = final
                output.append(final)
        return output

    def _flush_reliable_observations(self):
        state = getattr(self, "_reliable_state", None)
        if state is None:
            return []
        output = []
        for unit in state.contents.values():
            output.extend(self._finish_reliable_unit(unit))
        state.closed_epoch = max(state.closed_epoch, state.last_order[0])
        return output

    def _finalize_reliable_content(self, key, limit):
        from meeting_audio.application._observation_reliability import remember_closed_support

        state = getattr(self, "_reliable_state", None)
        if state is None or key not in state.contents:
            return []
        unit = state.contents[key]
        output = self._finish_reliable_unit(unit)
        remember_closed_support(state, key, unit, limit)
        return output
