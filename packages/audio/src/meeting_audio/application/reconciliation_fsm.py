"""Anti-Flicker Reconciliation Finite State Machine.

Manages the 3-state lifecycle of transcript segments:
    TENTATIVE → INTERIM → FINALIZED

Implements speaker label jitter suppression (N-consecutive stability threshold)
and token deduplication for overlapping sliding windows.

Reference: docs/W2-Concept/sections/audio_asr.tex — Algorithm 1.a
"""

from __future__ import annotations

from dataclasses import dataclass, field

from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.segment_state import SegmentState
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult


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
        return self.words[0].start_ms if self.words else 0

    @property
    def end_ms(self) -> int:
        return self.words[-1].end_ms if self.words else 0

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
        """Process a window's ASR + diarization results through the FSM.

        Returns a SegmentSnapshot if there is something to emit, or None
        if there is nothing to report (e.g. silence with no active segment).
        """
        # --- Silence detection ---
        if not words:
            return self._handle_silence()

        # --- No active segment → create TENTATIVE ---
        if self._active is None:
            return self._start_new_segment(words, speaker.speaker_id)

        # --- Speaker jitter suppression ---
        speaker_changed = self._check_speaker_change(speaker.speaker_id)

        if speaker_changed:
            # Finalize old segment, start new one
            self._finalize_active()
            new_seg = self._start_new_segment(words, speaker.speaker_id)
            # We return the new segment; the finalized one is implicit
            # (in a real pipeline, both would be emitted to a queue)
            return new_seg

        # --- Same speaker: update active segment (INTERIM) ---
        self._active.words = self.merge_tokens(self._active.words, words)
        self._active.revision += 1
        if self._active.state == SegmentState.TENTATIVE:
            self._active.state = SegmentState.INTERIM

        return self._snapshot(self._active)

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
        existing word are considered duplicates and are dropped. Non-overlapping
        incoming words are appended.
        """
        if not existing:
            return list(incoming)
        if not incoming:
            return list(existing)

        merged = list(existing)

        for word in incoming:
            # Check if this word is a duplicate of any existing word
            is_duplicate = False
            for ex in existing:
                # Temporal overlap: words overlap if one starts before the other ends
                overlap = (word.start_ms < ex.end_ms) and (word.end_ms > ex.start_ms)
                if overlap and word.word == ex.word:
                    is_duplicate = True
                    break

            if not is_duplicate:
                merged.append(word)

        return merged

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _start_new_segment(
        self,
        words: list[WordResult],
        speaker_id: str | None,
    ) -> SegmentSnapshot:
        """Create a new TENTATIVE segment."""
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
        snapshot = self._snapshot(self._active, is_final=True)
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
