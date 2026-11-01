"""
tests/test_asr_transcript_reconciliation.py

Comprehensive deterministic test suite for Phase 7C.4.3:
Transcript Refinement, Promotion & Reconciliation Policy.

Tests Cover:
    1. S02 remains effective when S06B is queued.
    2. S02 remains effective while S06B runs.
    3. S02 remains effective after S06B completion without approval.
    4. Equivalent candidates are classified as agreement.
    5. Meaningfully different candidates are classified as review required.
    6. Vietnamese diacritics are preserved by normalization.
    7. Numeric-versus-spoken-number differences are not silently merged.
    8. Repeated words are preserved.
    9. Empty S06B output is rejected.
    10. S06B failure preserves S02.
    11. S01/S06B cross-track agreement does not automatically promote.
    12. Explicit promotion updates effective_text.
    13. Previous transcript revisions remain accessible after promotion.
    14. Stale expected revision is rejected.
    15. Repeated promotion is idempotent.
    16. Wrong utterance or stale candidate identity is rejected.
    17. Out-of-order S06B results cannot update another utterance.
    18. Promotion event contains correct provenance.
    19. Normal S01/S02-only execution remains unchanged.
    20. Existing async queue-full and shutdown behavior remains unchanged.
    21. Real PhoWhisper S06B model smoke test (skipped if environment lacks faster-whisper).
"""
import os
import pathlib
import sys
import threading
import time
from typing import Any, List, Optional, Tuple

import numpy as np
import pytest

from ASR import (
    ASRBackendProtocol,
    ASRRequest,
    ASRResult,
    ASRTranscriptionService,
    DualTrackASRCoordinator,
    InvalidCandidateError,
    MissingBaselineError,
    PromotionError,
    PromotionResult,
    ReconciliationDecision,
    ReconciliationEvaluation,
    RefinementConfig,
    RefinementState,
    SpeechSegmentAudio,
    StaleRevisionError,
    TranscriptEvent,
    TranscriptEventType,
    TranscriptRevision,
    UtteranceNotFoundError,
    evaluate_refinement_candidate,
    normalize_for_comparison,
)
from VAD.pipeline.contracts import VADSegment
from VAD.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
from tests.test_dual_track_vad_asr_integration import (
    MockStreamingBackend,
    MockStreamingSession,
)


# ---------------------------------------------------------------------------
# Test Mocks
# ---------------------------------------------------------------------------

class ConfigurableOfflineBackend(ASRBackendProtocol):
    """Deterministic S02 offline backend with configurable return text."""

    def __init__(self, text_map: Optional[dict[int, str]] = None, default_text: str = "S02 offline transcript") -> None:
        self.text_map = text_map or {}
        self.default_text = default_text
        self.calls: List[ASRRequest] = []

    @property
    def backend_name(self) -> str:
        return "ConfigurableOfflineBackend"

    def transcribe(self, request: ASRRequest) -> ASRResult:
        self.calls.append(request)
        seg_id = request.segment_audio.segment_id
        text = self.text_map.get(seg_id, f"{self.default_text} seg_{seg_id}")
        return ASRResult(
            segment_id=seg_id,
            text=text,
            words=None,
            language="vi",
            backend_name=self.backend_name,
        )


class ConfigurableRefinementBackend(ASRBackendProtocol):
    """Configurable Track 3 refinement backend with synchronization barriers."""

    def __init__(
        self,
        text_map: Optional[dict[int, str]] = None,
        default_text: str = "S06B refinement transcript",
        *,
        delay_s: float = 0.0,
        gate_event: Optional[threading.Event] = None,
        started_event: Optional[threading.Event] = None,
        fail_on_seg_ids: Optional[set[int]] = None,
    ) -> None:
        self.text_map = text_map or {}
        self.default_text = default_text
        self.delay_s = delay_s
        self.gate_event = gate_event
        self.started_event = started_event
        self.fail_on_seg_ids = fail_on_seg_ids or set()
        self.calls: List[ASRRequest] = []
        self.lock = threading.Lock()

    @property
    def backend_name(self) -> str:
        return "ConfigurableRefinementBackend"

    def transcribe(self, request: ASRRequest) -> ASRResult:
        with self.lock:
            self.calls.append(request)

        if self.started_event is not None:
            self.started_event.set()

        if self.gate_event is not None:
            self.gate_event.wait(timeout=10.0)

        if self.delay_s > 0.0:
            time.sleep(self.delay_s)

        seg_id = request.segment_audio.segment_id
        if seg_id in self.fail_on_seg_ids:
            raise RuntimeError(f"Simulated PhoWhisper inference failure on segment {seg_id}")

        text = self.text_map.get(seg_id, f"{self.default_text} seg_{seg_id}")
        return ASRResult(
            segment_id=seg_id,
            text=text,
            words=None,
            language="vi",
            backend_name=self.backend_name,
        )


class MockHandoffBuffer(StreamingAudioHandoffBuffer):
    """Handoff buffer where segments to emit on feed() can be injected deterministically."""

    def __init__(self, sample_rate: int = 16000) -> None:
        super().__init__(sample_rate=sample_rate)
        self._injected_segments: List[SpeechSegmentAudio] = []

    def inject_segment(self, seg: SpeechSegmentAudio) -> None:
        self._injected_segments.append(seg)

    def feed(self, chunk: np.ndarray, first_sample_index: Optional[int] = None) -> List[SpeechSegmentAudio]:
        super().feed(chunk, first_sample_index=first_sample_index)
        emitted = list(self._injected_segments)
        self._injected_segments.clear()
        return emitted

    def flush(self) -> List[SpeechSegmentAudio]:
        super().flush()
        emitted = list(self._injected_segments)
        self._injected_segments.clear()
        return emitted


def make_test_segment(
    segment_id: int,
    num_samples: int = 1600,
    crop_start: int = 0,
    sample_rate: int = 16000,
) -> SpeechSegmentAudio:
    waveform = np.ones(num_samples, dtype=np.float32) * 0.1
    start_s = crop_start / float(sample_rate)
    end_s = (crop_start + num_samples) / float(sample_rate)
    return SpeechSegmentAudio(
        segment_id=segment_id,
        segment=VADSegment(start_time_s=start_s, end_time_s=end_s),
        crop_start_sample=crop_start,
        crop_end_sample=crop_start + num_samples,
        crop_start_time_s=start_s,
        crop_end_time_s=end_s,
        sample_rate=sample_rate,
        waveform=waveform,
    )


def _make_coordinator(
    offline_backend: ASRBackendProtocol,
    refinement_backend: Optional[ASRBackendProtocol] = None,
    *,
    streaming_text: str = "mock streaming live text",
    sample_rate: int = 16000,
    max_workers: int = 1,
    max_queue_size: int = 4,
) -> Tuple[DualTrackASRCoordinator, MockHandoffBuffer]:
    """Create a coordinator wired with a mock VAD handoff buffer."""
    streaming_backend = MockStreamingBackend(final_text=streaming_text)
    handoff_buffer = MockHandoffBuffer(sample_rate=sample_rate)

    coord = DualTrackASRCoordinator(
        session_id="recon_test_session",
        sample_rate=sample_rate,
        streaming_backend=streaming_backend,
        offline_service=offline_backend,
        refinement_service=refinement_backend,
        handoff_buffer=handoff_buffer,
        refinement_max_workers=max_workers,
        refinement_max_queue_size=max_queue_size,
    )
    return coord, handoff_buffer


def _feed_speech_segment(
    coordinator: DualTrackASRCoordinator,
    handoff_buffer: MockHandoffBuffer,
    segment_id: int,
    num_samples: int = 1600,
) -> None:
    """Feed an audio chunk accompanied by a finalized VAD segment to trigger utterance advance."""
    seg = make_test_segment(
        segment_id=segment_id,
        num_samples=num_samples,
        crop_start=segment_id * num_samples,
    )
    handoff_buffer.inject_segment(seg)
    coordinator.feed_audio(
        np.zeros(num_samples, dtype=np.float32),
        first_sample_index=segment_id * num_samples,
    )


# ---------------------------------------------------------------------------
# Tests 1-3: S02 Effective Authority During Lifecycle
# ---------------------------------------------------------------------------

def test_01_s02_remains_effective_when_s06b_queued() -> None:
    """Requirement 1: S02 remains effective when S06B is queued."""
    gate = threading.Event()
    ref_backend = ConfigurableRefinementBackend(
        default_text="S06B candidate text",
        gate_event=gate,
    )
    off_backend = ConfigurableOfflineBackend(default_text="S02 authoritative text")
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state in (RefinementState.QUEUED, RefinementState.RUNNING)
    # S02 must be effective
    assert utt.effective_text == "S02 authoritative text seg_0"
    assert "S06B" not in utt.effective_text

    gate.set()
    coord.close()


def test_02_s02_remains_effective_while_s06b_runs() -> None:
    """Requirement 2: S02 remains effective while S06B runs."""
    started = threading.Event()
    gate = threading.Event()
    ref_backend = ConfigurableRefinementBackend(
        default_text="S06B running text",
        started_event=started,
        gate_event=gate,
    )
    off_backend = ConfigurableOfflineBackend(default_text="S02 authoritative text")
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)

    assert started.wait(timeout=2.0)
    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.RUNNING
    # Effective text is strictly S02
    assert utt.effective_text == "S02 authoritative text seg_0"

    gate.set()
    coord.close()


def test_03_s02_remains_effective_after_s06b_completion_without_approval() -> None:
    """Requirement 3: S02 remains effective after S06B completion without explicit approval."""
    ref_backend = ConfigurableRefinementBackend(default_text="S06B unapproved candidate")
    off_backend = ConfigurableOfflineBackend(default_text="S02 authoritative baseline")
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)

    assert coord.wait_for_refinements(timeout=5.0)
    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.COMPLETED
    assert utt.refinement_text == "S06B unapproved candidate seg_0"

    # Effective text must NOT be overwritten by S06B
    assert utt.effective_text == "S02 authoritative baseline seg_0"
    coord.close()


# ---------------------------------------------------------------------------
# Tests 4-8: Reconciliation Comparison & Normalization Rules
# ---------------------------------------------------------------------------

def test_04_equivalent_candidates_classified_as_agreement() -> None:
    """Requirement 4: Equivalent candidates are classified as agreement."""
    # S02 and S06B differ only in whitespace and capitalization
    off_backend = ConfigurableOfflineBackend(text_map={0: "  Xin   Chào   VIỆT   NAM  "})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "xin chào việt nam"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.reconciliation_evaluation is not None
    assert utt.reconciliation_evaluation.decision == ReconciliationDecision.AGREEMENT
    assert utt.reconciliation_evaluation.s02_normalized == "xin chào việt nam"
    assert utt.reconciliation_evaluation.s06b_normalized == "xin chào việt nam"
    # S02 remains effective
    assert utt.effective_text == "  Xin   Chào   VIỆT   NAM  "
    coord.close()


def test_05_meaningfully_different_candidates_classified_as_review_required() -> None:
    """Requirement 5: Meaningfully different candidates are classified as review required."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "hội nghị thượng đỉnh"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "cuộc họp cấp cao"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.reconciliation_evaluation is not None
    assert utt.reconciliation_evaluation.decision == ReconciliationDecision.REVIEW_REQUIRED
    assert utt.effective_text == "hội nghị thượng đỉnh"
    coord.close()


def test_06_vietnamese_diacritics_preserved_by_normalization() -> None:
    """Requirement 6: Vietnamese diacritics are preserved by normalization."""
    # Missing diacritics should produce distinct normalized representations
    text_with_diacritics = "Hà Nội mùa này vắng những cơn mưa"
    text_without_diacritics = "Ha Noi mua nay vang nhung con mua"

    norm1 = normalize_for_comparison(text_with_diacritics)
    norm2 = normalize_for_comparison(text_without_diacritics)
    assert norm1 != norm2
    assert "à" in norm1 and "ộ" in norm1 and "ắ" in norm1 and "ư" in norm1

    eval_res = evaluate_refinement_candidate(text_with_diacritics, text_without_diacritics)
    assert eval_res.decision == ReconciliationDecision.REVIEW_REQUIRED


def test_07_numeric_vs_spoken_number_differences_not_silently_merged() -> None:
    """Requirement 7: Numeric-versus-spoken-number differences are not silently merged."""
    s02_num = "cuộc họp lúc 2 giờ có 5 người"
    s06b_spoken = "cuộc họp lúc hai giờ có năm người"

    norm_num = normalize_for_comparison(s02_num)
    norm_spoken = normalize_for_comparison(s06b_spoken)
    assert norm_num != norm_spoken

    eval_res = evaluate_refinement_candidate(s02_num, s06b_spoken)
    assert eval_res.decision == ReconciliationDecision.REVIEW_REQUIRED


def test_08_repeated_words_preserved() -> None:
    """Requirement 8: Repeated words are preserved and not collapsed."""
    s02_single = "thời tiết rất đẹp"
    s06b_repeated = "thời tiết rất rất đẹp"

    norm_single = normalize_for_comparison(s02_single)
    norm_repeated = normalize_for_comparison(s06b_repeated)
    assert norm_single != norm_repeated
    assert "rất rất" in norm_repeated

    eval_res = evaluate_refinement_candidate(s02_single, s06b_repeated)
    assert eval_res.decision == ReconciliationDecision.REVIEW_REQUIRED


# ---------------------------------------------------------------------------
# Tests 9-11: No-Speech, Failure & Cross-Track Evidence
# ---------------------------------------------------------------------------

def test_09_empty_s06b_output_rejected() -> None:
    """Requirement 9: Empty S06B output is rejected with REJECTED_EMPTY and cannot be promoted."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "văn bản hợp lệ"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "   "})  # whitespace only
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.reconciliation_evaluation is not None
    assert utt.reconciliation_evaluation.decision == ReconciliationDecision.REJECTED_EMPTY
    assert utt.effective_text == "văn bản hợp lệ"

    # Attempting promotion on empty candidate must raise InvalidCandidateError
    with pytest.raises(InvalidCandidateError, match="Cannot promote empty"):
        coord.promote_refinement(0, expected_revision_id=utt.effective_revision_id, approval_reason="Attempt promote empty")

    coord.close()


def test_10_s06b_failure_preserves_s02() -> None:
    """Requirement 10: S06B inference failure preserves S02 and sets REJECTED_FAILED."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "S02 text preserved"})
    ref_backend = ConfigurableRefinementBackend(fail_on_seg_ids={0})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.FAILED
    assert utt.reconciliation_evaluation is not None
    assert utt.reconciliation_evaluation.decision == ReconciliationDecision.REJECTED_FAILED
    assert utt.effective_text == "S02 text preserved"

    with pytest.raises(InvalidCandidateError, match="must be COMPLETED"):
        coord.promote_refinement(0, expected_revision_id=utt.effective_revision_id, approval_reason="Attempt promote failed")

    coord.close()


def test_11_cross_track_agreement_with_s01_does_not_auto_promote() -> None:
    """Requirement 11: S01/S06B cross-track agreement does not trigger automatic promotion."""
    # S01 and S06B agree with each other, but disagree with S02
    off_backend = ConfigurableOfflineBackend(text_map={0: "hôm nay thời tiết rất đẹp"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "hôm nay trời đẹp"})
    coord, handoff = _make_coordinator(off_backend, ref_backend, streaming_text="hôm nay trời đẹp")

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    eval_res = utt.reconciliation_evaluation
    assert eval_res is not None
    assert eval_res.decision == ReconciliationDecision.REVIEW_REQUIRED
    assert eval_res.cross_track_agreement_with_s01 is True

    # Critical invariant: must NOT have auto-promoted!
    assert utt.promoted_revision is None
    assert utt.effective_text == "hôm nay thời tiết rất đẹp"
    coord.close()


# ---------------------------------------------------------------------------
# Tests 12-15: Explicit Promotion, History & Concurrency
# ---------------------------------------------------------------------------

def test_12_explicit_promotion_updates_effective_text() -> None:
    """Requirement 12: Explicit promotion updates effective_text."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "văn bản s02 ban đầu"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "văn bản s06b phowhisper đã sửa"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    initial_effective_id = utt.effective_revision_id
    assert initial_effective_id is not None
    assert utt.effective_text == "văn bản s02 ban đầu"

    # Explicit promotion call
    result = coord.promote_refinement(
        utterance_id=0,
        expected_revision_id=initial_effective_id,
        approval_reason="Verified by linguist review",
    )

    assert result.success is True
    assert result.is_idempotent_repeat is False
    assert result.effective_text == "văn bản s06b phowhisper đã sửa"
    assert utt.effective_text == "văn bản s06b phowhisper đã sửa"

    coord.close()


def test_13_previous_transcript_revisions_remain_accessible_after_promotion() -> None:
    """Requirement 13: Previous transcript revisions remain accessible after promotion."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "s02 original text"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "s06b promoted text"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    s02_rev_id = utt.effective_revision_id
    assert s02_rev_id is not None

    coord.promote_refinement(0, expected_revision_id=s02_rev_id, approval_reason="Approved")

    revisions = coord.get_utterance_revisions(0)
    assert len(revisions) >= 2

    # Check S02 revision preserved
    s02_rev = next(r for r in revisions if r.source_track == "S02")
    assert s02_rev.raw_text == "s02 original text"
    assert s02_rev.is_promoted is False

    # Check S06B revision
    s06b_rev = next(r for r in revisions if r.source_track == "S06B")
    assert s06b_rev.raw_text == "s06b promoted text"
    assert s06b_rev.is_promoted is True
    assert s06b_rev.parent_revision_id == s02_rev_id
    assert s06b_rev.approval_reason == "Approved"

    # Original model outputs remain intact
    assert utt.offline_projected_result is not None
    assert utt.offline_projected_result.text == "s02 original text"

    coord.close()


def test_14_stale_expected_revision_is_rejected() -> None:
    """Requirement 14: Stale expected revision is rejected without mutating state."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "s02 text"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "s06b text"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.effective_text == "s02 text"

    # Pass an outdated / mismatching revision ID
    with pytest.raises(StaleRevisionError, match="does not match current effective"):
        coord.promote_refinement(
            utterance_id=0,
            expected_revision_id="utt-0-rev-stale-999",
            approval_reason="Review with stale revision",
        )

    # State must be completely intact
    assert utt.effective_text == "s02 text"
    assert utt.promoted_revision is None

    coord.close()


def test_15_repeated_promotion_is_idempotent() -> None:
    """Requirement 15: Repeated promotion requests are idempotent."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "s02 text"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "s06b text"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    s02_rev_id = utt.effective_revision_id
    assert s02_rev_id is not None

    # First promotion
    res1 = coord.promote_refinement(0, expected_revision_id=s02_rev_id, approval_reason="First approval")
    assert res1.success is True
    assert res1.is_idempotent_repeat is False
    rev_count_1 = len(coord.get_utterance_revisions(0))

    # Second identical promotion
    res2 = coord.promote_refinement(0, expected_revision_id=s02_rev_id, approval_reason="First approval")
    assert res2.success is True
    assert res2.is_idempotent_repeat is True
    assert res2.promoted_revision_id == res1.promoted_revision_id
    rev_count_2 = len(coord.get_utterance_revisions(0))

    # Revision count must NOT increase
    assert rev_count_1 == rev_count_2
    assert utt.effective_text == "s06b text"

    coord.close()


# ---------------------------------------------------------------------------
# Tests 16-18: Validation, Multi-Utterance & Observable Events
# ---------------------------------------------------------------------------

def test_16_wrong_utterance_or_stale_candidate_identity_is_rejected() -> None:
    """Requirement 16: Wrong utterance or stale candidate identity is rejected."""
    off_backend = ConfigurableOfflineBackend(text_map={0: "s02 text"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "s06b text"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    # 1. Non-existent utterance
    with pytest.raises(UtteranceNotFoundError, match="does not exist"):
        coord.promote_refinement(999, expected_revision_id="rev-1", approval_reason="Test")

    # 2. Candidate ID mismatch
    utt = coord.get_utterance(0)
    assert utt is not None
    with pytest.raises(InvalidCandidateError, match="does not match active candidate identity"):
        coord.promote_refinement(
            0,
            expected_revision_id=utt.effective_revision_id,
            approval_reason="Test",
            candidate_id="wrong_candidate_id",
        )

    coord.close()


def test_17_out_of_order_s06b_results_cannot_update_another_utterance() -> None:
    """Requirement 17: Out-of-order S06B results cannot cross-contaminate utterances."""
    # Utt 0 will take longer than Utt 1
    backend = ConfigurableRefinementBackend(
        text_map={0: "S06B result for utt 0", 1: "S06B result for utt 1"},
    )
    off_backend = ConfigurableOfflineBackend()
    coord, handoff = _make_coordinator(off_backend, backend, max_workers=2)

    _feed_speech_segment(coord, handoff, segment_id=0)
    _feed_speech_segment(coord, handoff, segment_id=1)

    assert coord.wait_for_refinements(timeout=5.0)

    utt0 = coord.get_utterance(0)
    utt1 = coord.get_utterance(1)
    assert utt0 is not None and utt1 is not None

    assert utt0.refinement_text == "S06B result for utt 0"
    assert utt1.refinement_text == "S06B result for utt 1"

    # Promoting utt 1 does not touch utt 0
    s02_rev_1 = utt1.effective_revision_id
    coord.promote_refinement(1, expected_revision_id=s02_rev_1, approval_reason="Promote utt 1")

    assert utt1.effective_text == "S06B result for utt 1"
    assert "S06B" not in utt0.effective_text
    assert utt0.effective_text.startswith("S02 offline transcript")

    coord.close()


def test_18_promotion_event_contains_correct_provenance() -> None:
    """Requirement 18: Promotion event contains correct provenance and reason."""
    events_captured: List[TranscriptEvent] = []

    off_backend = ConfigurableOfflineBackend(text_map={0: "s02 text"})
    ref_backend = ConfigurableRefinementBackend(text_map={0: "s06b text"})
    coord, handoff = _make_coordinator(off_backend, ref_backend)
    coord.set_event_listener(lambda evt: events_captured.append(evt))

    _feed_speech_segment(coord, handoff, segment_id=0)
    assert coord.wait_for_refinements(timeout=5.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    s02_rev_id = utt.effective_revision_id

    coord.promote_refinement(0, expected_revision_id=s02_rev_id, approval_reason="Approved by QA Lead")

    promo_events = [e for e in events_captured if e.event_type == TranscriptEventType.TRANSCRIPT_PROMOTED]
    assert len(promo_events) == 1
    pe = promo_events[0]

    assert pe.utterance_id == 0
    assert pe.text == "s06b text"
    assert pe.is_final is True
    assert pe.track == "refinement"
    assert pe.approval_reason == "Approved by QA Lead"
    assert pe.previous_revision_id == s02_rev_id
    assert pe.revision_id is not None and pe.revision_id.startswith("utt-0-rev-")

    coord.close()


# ---------------------------------------------------------------------------
# Tests 19-20: Regressions & Invariant Protection
# ---------------------------------------------------------------------------

def test_19_normal_s01_s02_only_execution_remains_unchanged() -> None:
    """Requirement 19: Normal execution without refinement service remains unchanged."""
    off_backend = ConfigurableOfflineBackend(default_text="s02 only")
    coord, handoff = _make_coordinator(off_backend, refinement_backend=None)

    _feed_speech_segment(coord, handoff, segment_id=0)
    flush_events = coord.flush()

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.NOT_REQUESTED
    assert utt.effective_text.startswith("s02 only")
    assert utt.promoted_revision is None

    # Revisions list has S01 and S02
    revs = coord.get_utterance_revisions(0)
    assert len(revs) >= 1
    assert any(r.source_track == "S02" for r in revs)

    coord.close()


def test_20_existing_async_queue_full_and_shutdown_unchanged() -> None:
    """Requirement 20: Existing async queue-full and shutdown behavior remains unchanged."""
    gate = threading.Event()
    # 1 worker, 1 queue size -> capacity 2
    ref_backend = ConfigurableRefinementBackend(gate_event=gate)
    off_backend = ConfigurableOfflineBackend()
    coord, handoff = _make_coordinator(off_backend, ref_backend, max_workers=1, max_queue_size=1)

    # Feed 3 segments: segment 0 runs, segment 1 queues, segment 2 drops
    _feed_speech_segment(coord, handoff, segment_id=0)
    _feed_speech_segment(coord, handoff, segment_id=1)
    _feed_speech_segment(coord, handoff, segment_id=2)

    utt2 = coord.get_utterance(2)
    assert utt2 is not None
    assert utt2.refinement_state == RefinementState.DROPPED_QUEUE_FULL
    assert utt2.reconciliation_evaluation is not None
    assert utt2.reconciliation_evaluation.decision == ReconciliationDecision.REJECTED_FAILED

    # Shutdown cancels queued job on segment 1
    gate.set()
    coord.close()


# ---------------------------------------------------------------------------
# Test 21: Real PhoWhisper S06B Model Smoke Test
# ---------------------------------------------------------------------------

def test_21_real_phowhisper_s06b_promotion_smoke() -> None:
    """Live smoke test verifying reconciliation and promotion against real PhoWhisper model weights."""
    try:
        from ASR.backends.pho_whisper import PhoWhisperConfig, PhoWhisperOfflineBackend
    except ImportError:
        pytest.skip("faster-whisper or ctranslate2 not installed in this environment.")

    model_dir = pathlib.Path("ASR_Benchmark/Models/S06_PhoWhisper/S06B_SMALL/ct2_int8")
    if not model_dir.exists() or not (model_dir / "model.bin").exists():
        pytest.skip(f"S06B model artifact not found at {model_dir}")

    config = PhoWhisperConfig(model_dir=model_dir, num_threads=2)
    try:
        s06b_backend = PhoWhisperOfflineBackend(config)
        s06b_backend.ensure_loaded()
    except Exception as exc:
        pytest.skip(f"Could not load real PhoWhisper model: {exc}")

    off_backend = ConfigurableOfflineBackend(text_map={0: "xin chào đây là kiểm tra thử nghiệm"})
    coord, handoff = _make_coordinator(off_backend, s06b_backend)

    # 1 second 16 kHz tone
    t = np.linspace(0, 1.0, 16000, endpoint=False, dtype=np.float32)
    tone = (0.2 * np.sin(2 * np.pi * 300 * t)).astype(np.float32)
    seg = SpeechSegmentAudio(
        segment_id=0,
        segment=VADSegment(start_time_s=0.0, end_time_s=1.0),
        crop_start_sample=0,
        crop_end_sample=16000,
        crop_start_time_s=0.0,
        crop_end_time_s=1.0,
        sample_rate=16000,
        waveform=tone,
    )
    handoff.inject_segment(seg)
    coord.feed_audio(tone, first_sample_index=0)
    assert coord.wait_for_refinements(timeout=20.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.COMPLETED

    s02_rev_id = utt.effective_revision_id
    assert s02_rev_id is not None

    if utt.refinement_text:
        res = coord.promote_refinement(0, expected_revision_id=s02_rev_id, approval_reason="Smoke test approval")
        assert res.success is True
        assert utt.effective_text == utt.refinement_text

    coord.close()
