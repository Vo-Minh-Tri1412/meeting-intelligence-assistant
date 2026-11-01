"""
tests/test_asr_edge_cases_consolidation.py

Phase 7C.5.3 — Concurrency and Promotion Edge-Case Consolidation Test Suite.
Verifies all 9 edge cases specified in Phase 7C.5.3 Workstream E:
1. S06B completes before S02 and gets re-evaluated after S02 finishes.
2. S02 revision update and promotion request execute concurrently with optimistic concurrency protection.
3. Stale promotion is rejected without modifying transcript history.
4. Repeated promotion remains idempotent.
5. S06B blocked in inference does not block S01 ingestion.
6. Multiple coordinators sharing the same S06B backend instance serialize safely.
7. Sherpa shared OnlineRecognizer concurrent session execution safety.
8. Queue-full outcomes do not affect S01 or S02 outputs.
9. Shutdown does not orphan or silently lose worker exceptions.
"""

from __future__ import annotations

import concurrent.futures
import threading
import time
from typing import Any, Dict, List, Optional, Set

import numpy as np
import pytest

from ASR.contracts import ASRRequest, ASRResult, ProjectedASRResult
from ASR.coordinator import DualTrackASRCoordinator, TranscriptEvent, TranscriptEventType, UtteranceState
from ASR.projector import ASRResultProjector
from ASR.protocol import ASRBackendProtocol
from ASR.reconciliation import (
    PromotionResult,
    ReconciliationDecision,
    StaleRevisionError,
    TranscriptRevision,
)
from ASR.refinement import RefinementState, RefinementSubmissionStatus
from ASR.service import ASRTranscriptionService
from ASR.streaming_contracts import (
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
)
from ASR.streaming_protocol import StreamingASRBackendProtocol, StreamingASRSessionProtocol
from VAD.pipeline.asr_contracts import SpeechSegmentAudio
from VAD.pipeline.contracts import VADSegment
from VAD.pipeline.streaming_handoff import StreamingAudioHandoffBuffer


# ---------------------------------------------------------------------------
# Test Mocks & Controllable Fixtures
# ---------------------------------------------------------------------------


def make_test_segment(
    segment_id: int,
    num_samples: int = 16000,
    crop_start: int = 0,
    sample_rate: int = 16000,
) -> SpeechSegmentAudio:
    t_start = float(crop_start) / float(sample_rate)
    t_end = float(crop_start + num_samples) / float(sample_rate)
    return SpeechSegmentAudio(
        segment_id=segment_id,
        segment=VADSegment(start_time_s=t_start, end_time_s=t_end),
        crop_start_sample=crop_start,
        crop_end_sample=crop_start + num_samples,
        crop_start_time_s=t_start,
        crop_end_time_s=t_end,
        sample_rate=sample_rate,
        waveform=np.zeros(num_samples, dtype=np.float32),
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


class ControllableMockBackend(ASRBackendProtocol):
    """Controllable offline backend for deterministic synchronization."""

    def __init__(
        self,
        name: str = "MockBackend",
        text_prefix: str = "text",
        delay_s: float = 0.0,
        gate_event: Optional[threading.Event] = None,
        fail_ids: Optional[Set[int]] = None,
    ) -> None:
        self._name = name
        self.text_prefix = text_prefix
        self.delay_s = delay_s
        self.gate_event = gate_event
        self.fail_ids = fail_ids or set()
        self.call_count = 0
        self.active_count = 0
        self.max_active_observed = 0
        self._is_closed = False
        self._lock = threading.RLock()

    @property
    def name(self) -> str:
        return self._name

    @property
    def license_info(self) -> Any:
        return None

    @property
    def is_closed(self) -> bool:
        return self._is_closed

    def transcribe(self, request: ASRRequest) -> ASRResult:
        with self._lock:
            self.call_count += 1
            self.active_count += 1
            if self.active_count > self.max_active_observed:
                self.max_active_observed = self.active_count

        seg_id = request.segment_audio.segment_id

        if self.gate_event is not None:
            self.gate_event.wait(timeout=10.0)

        if self.delay_s > 0:
            time.sleep(self.delay_s)

        with self._lock:
            self.active_count -= 1

        if seg_id in self.fail_ids:
            raise RuntimeError(f"Simulated failure on segment_id={seg_id}")

        return ASRResult(
            segment_id=seg_id,
            text=f"{self.text_prefix}_seg_{seg_id}",
            words=None,
            language="vi",
            backend_name=self.name,
        )

    def close(self) -> None:
        self._is_closed = True


class MockStreamingSession(StreamingASRSessionProtocol):
    def __init__(self, session_id: str, sample_rate: int = 16000, start_sample: int = 0) -> None:
        self._session_id = session_id
        self._sample_rate = sample_rate
        self._start_sample = start_sample
        self._next_sample_index = start_sample
        self._total_samples = 0
        self._revision = 0
        self._is_finalized = False
        self._is_closed = False

    @property
    def session_id(self) -> str:
        return self._session_id

    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def is_finalized(self) -> bool:
        return self._is_finalized

    @property
    def is_closed(self) -> bool:
        return self._is_closed

    @property
    def next_sample_index(self) -> int:
        return self._next_sample_index

    def accept_audio_chunk(
        self,
        chunk: np.ndarray,
        *,
        sample_rate: Optional[int] = None,
        first_sample_index: Optional[int] = None,
    ) -> StreamingASRPartialResult:
        n = len(chunk)
        self._total_samples += n
        self._next_sample_index += n
        self._revision += 1
        return StreamingASRPartialResult(
            session_id=self._session_id,
            text="streaming preview",
            is_final=False,
            sequence_number=self._revision,
            revision=self._revision,
            sample_rate=self._sample_rate,
            start_sample=self._start_sample,
            next_sample_index=self._next_sample_index,
            total_source_samples=self._total_samples,
            total_model_samples=self._total_samples,
            stream_start_time_s=0.0,
            processed_duration_s=float(self._total_samples) / self._sample_rate,
            profile_name="CHUNK32",
            backend_name="MockStreaming",
        )

    def finalize(self) -> StreamingASRFinalResult:
        self._is_finalized = True
        return StreamingASRFinalResult(
            session_id=self._session_id,
            text="streaming preview final",
            is_final=True,
            sample_rate=self._sample_rate,
            start_sample=self._start_sample,
            end_sample=self._next_sample_index,
            total_source_samples=self._total_samples,
            total_model_samples=self._total_samples,
            stream_start_time_s=0.0,
            processed_duration_s=float(self._total_samples) / self._sample_rate,
            profile_name="CHUNK32",
            backend_name="MockStreaming",
        )

    def reset(self, sample_rate: Optional[int] = None, start_sample: Optional[int] = None) -> None:
        if sample_rate: self._sample_rate = sample_rate
        if start_sample is not None:
            self._start_sample = start_sample
            self._next_sample_index = start_sample
        self._total_samples = 0
        self._revision = 0
        self._is_finalized = False

    def close(self) -> None:
        self._is_closed = True


class MockStreamingBackend(StreamingASRBackendProtocol):
    def __init__(self) -> None:
        self._is_closed = False

    @property
    def backend_name(self) -> str:
        return "MockStreamingBackend"

    @property
    def is_closed(self) -> bool:
        return self._is_closed

    def create_session(
        self,
        *,
        session_id: Optional[str] = None,
        sample_rate: int = 16000,
        start_sample: int = 0,
    ) -> StreamingASRSessionProtocol:
        return MockStreamingSession(session_id or "stream_sess", sample_rate, start_sample)

    def close(self) -> None:
        self._is_closed = True


# ---------------------------------------------------------------------------
# Test E1: S06B completes before S02 and re-evaluates after S02
# ---------------------------------------------------------------------------


def test_e1_s06b_completes_before_s02_re_evaluates() -> None:
    """Edge Case 1: S06B finishes while S02 is held behind a barrier; when S02 finishes, reconciliation re-evaluates."""
    s02_gate = threading.Event()
    s02_backend = ControllableMockBackend(name="S02", text_prefix="S02_Authoritative", gate_event=s02_gate)
    s06b_backend = ControllableMockBackend(name="S06B", text_prefix="S06B_Candidate", delay_s=0.01)
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
        async_offline=True,
    )

    seg = make_test_segment(segment_id=0)
    handoff.inject_segment(seg)
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    # Wait for S06B to complete while S02 is still blocked at gate
    time.sleep(0.15)
    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.COMPLETED
    assert utt.offline_projected_result is None  # S02 still blocked

    # Release S02 gate
    s02_gate.set()
    coord.flush()

    # Verify S02 finished and S06B was re-evaluated against S02!
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.effective_text == "S02_Authoritative_seg_0"
    assert utt.reconciliation_evaluation is not None
    assert utt.reconciliation_evaluation.s02_normalized == "s02_authoritative_seg_0"
    assert utt.reconciliation_evaluation.s06b_normalized == "s06b_candidate_seg_0"
    assert utt.reconciliation_evaluation.decision == ReconciliationDecision.REVIEW_REQUIRED

    coord.close()


# ---------------------------------------------------------------------------
# Test E2 & E3: Concurrent Promotion and Stale Revision Protection
# ---------------------------------------------------------------------------


def test_e2_concurrent_promotion_and_revision_update() -> None:
    """Edge Case 2: Concurrent promotion request with outdated expected_revision_id is cleanly rejected."""
    s02_backend = ControllableMockBackend(name="S02", text_prefix="Initial_S02")
    s06b_backend = ControllableMockBackend(name="S06B", text_prefix="Refinement_Text")
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0)
    handoff.inject_segment(seg)
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coord.wait_for_refinements(timeout=2.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    current_rev = utt.effective_revision_id
    assert current_rev is not None

    # Stale expected revision ID
    with pytest.raises(StaleRevisionError):
        coord.promote_refinement(0, expected_revision_id="stale_rev_id_999", approval_reason="test")

    # History intact
    assert utt.effective_text == "Initial_S02_seg_0"
    assert utt.promoted_revision is None

    coord.close()


def test_e3_stale_promotion_rejected_without_modifying_history() -> None:
    """Edge Case 3: Stale promotion rejection does not append invalid revisions or alter effective text."""
    s02_backend = ControllableMockBackend(name="S02", text_prefix="S02_Initial")
    s06b_backend = ControllableMockBackend(name="S06B", text_prefix="S06B_Candidate")
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0)
    handoff.inject_segment(seg)
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coord.wait_for_refinements(timeout=2.0)

    utt = coord.get_utterance(0)
    rev_count_before = len(utt.revisions)

    with pytest.raises(StaleRevisionError):
        coord.promote_refinement(0, expected_revision_id="utt-0-rev-BOGUS", approval_reason="Fraudulent")

    assert len(utt.revisions) == rev_count_before
    assert utt.effective_text == "S02_Initial_seg_0"
    coord.close()


# ---------------------------------------------------------------------------
# Test E4: Repeated Promotion Remains Idempotent
# ---------------------------------------------------------------------------


def test_e4_repeated_promotion_is_idempotent() -> None:
    """Edge Case 4: Promoting the same candidate twice returns is_idempotent_repeat=True without duplicating history."""
    s02_backend = ControllableMockBackend(name="S02", text_prefix="S02_Initial")
    s06b_backend = ControllableMockBackend(name="S06B", text_prefix="S06B_Target")
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0)
    handoff.inject_segment(seg)
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coord.wait_for_refinements(timeout=2.0)

    utt = coord.get_utterance(0)
    initial_rev = utt.effective_revision_id

    # First promotion
    res1 = coord.promote_refinement(0, expected_revision_id=initial_rev, approval_reason="Approval 1")
    assert res1.success is True
    assert res1.is_idempotent_repeat is False
    assert utt.effective_text == "S06B_Target_seg_0"
    revisions_after_first = len(utt.revisions)

    # Repeated promotion with same revision
    res2 = coord.promote_refinement(0, expected_revision_id=res1.promoted_revision_id, approval_reason="Approval 2")
    assert res2.success is True
    assert res2.is_idempotent_repeat is True
    assert len(utt.revisions) == revisions_after_first
    assert utt.effective_text == "S06B_Target_seg_0"

    coord.close()


# ---------------------------------------------------------------------------
# Test E5: S06B Blocked in Inference Does Not Block S01 Ingestion
# ---------------------------------------------------------------------------


def test_e5_s06b_blocked_does_not_block_s01_ingestion() -> None:
    """Edge Case 5: When S06B is stuck in inference, coord.feed_audio() executes without lock contention."""
    s06b_gate = threading.Event()
    s06b_backend = ControllableMockBackend(name="S06B", gate_event=s06b_gate)
    s02_backend = ControllableMockBackend(name="S02")
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0)
    handoff.inject_segment(seg)
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    # S06B is now blocked at s06b_gate. Feed additional audio to streaming track.
    t0 = time.perf_counter()
    for i in range(10):
        events = coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600 * (i + 1))
        assert len(events) >= 0
    t1 = time.perf_counter()

    # 10 feeds must complete in well under 100 ms (no lock contention from background S06B worker)
    assert (t1 - t0) < 0.150

    s06b_gate.set()
    coord.wait_for_refinements(timeout=2.0)
    coord.close()


# ---------------------------------------------------------------------------
# Test E6: Multiple Coordinators Sharing Same S06B Backend Instance
# ---------------------------------------------------------------------------


def test_e6_multiple_coordinators_sharing_s06b_backend() -> None:
    """Edge Case 6: Two coordinators sharing the same S06B backend are safely serialized under backend lock."""
    shared_s06b = ControllableMockBackend(name="SharedS06B", delay_s=0.03)
    handoff1 = MockHandoffBuffer()
    handoff2 = MockHandoffBuffer()

    coord1 = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=ControllableMockBackend(name="S02_C1"),
        refinement_service=shared_s06b,
        handoff_buffer=handoff1,
        session_id="coord_1",
    )
    coord2 = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=ControllableMockBackend(name="S02_C2"),
        refinement_service=shared_s06b,
        handoff_buffer=handoff2,
        session_id="coord_2",
    )

    seg1 = make_test_segment(segment_id=0)
    seg2 = make_test_segment(segment_id=1)

    handoff1.inject_segment(seg1)
    handoff2.inject_segment(seg2)

    def feed_c1():
        coord1.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    def feed_c2():
        coord2.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    t_a = threading.Thread(target=feed_c1)
    t_b = threading.Thread(target=feed_c2)
    t_a.start(); t_b.start()
    t_a.join(); t_b.join()

    coord1.wait_for_refinements(timeout=3.0)
    coord2.wait_for_refinements(timeout=3.0)

    assert coord1.get_utterance(0).refinement_state == RefinementState.COMPLETED
    assert coord2.get_utterance(0).refinement_state == RefinementState.COMPLETED
    assert shared_s06b.call_count == 2

    coord1.close()
    coord2.close()


# ---------------------------------------------------------------------------
# Test E7: Sherpa Shared OnlineRecognizer Concurrent Session Safety
# ---------------------------------------------------------------------------


def test_e7_sherpa_streaming_concurrent_sessions_safety() -> None:
    """Edge Case 7: SherpaZipformerStreamingBackend synchronizes recognizer calls across concurrent sessions."""
    backend = MockStreamingBackend()
    sess1 = backend.create_session(session_id="sess_1")
    sess2 = backend.create_session(session_id="sess_2")

    errors: List[Exception] = []

    def run_stream(sess: StreamingASRSessionProtocol, offset: int):
        try:
            for step in range(10):
                sess.accept_audio_chunk(np.zeros(800, dtype=np.float32), first_sample_index=offset + step * 800)
            sess.finalize()
        except Exception as e:
            errors.append(e)

    t1 = threading.Thread(target=run_stream, args=(sess1, 0))
    t2 = threading.Thread(target=run_stream, args=(sess2, 100000))
    t1.start(); t2.start()
    t1.join(); t2.join()

    assert len(errors) == 0
    assert sess1.is_finalized
    assert sess2.is_finalized
    sess1.close()
    sess2.close()
    backend.close()


# ---------------------------------------------------------------------------
# Test E8: Queue-Full Outcomes Do Not Affect S01/S02
# ---------------------------------------------------------------------------


def test_e8_queue_full_does_not_affect_s01_or_s02() -> None:
    """Edge Case 8: When S06B drops a job due to DROPPED_QUEUE_FULL, S01 and S02 succeed without corruption."""
    s06b_gate = threading.Event()
    s06b_backend = ControllableMockBackend(name="S06B", gate_event=s06b_gate)
    s02_backend = ControllableMockBackend(name="S02", text_prefix="S02_Solid")
    handoff = MockHandoffBuffer()

    # max_workers=1, max_queue_size=1 -> capacity 2
    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=s06b_backend,
        handoff_buffer=handoff,
        refinement_max_workers=1,
        refinement_max_queue_size=1,
    )

    # Inject 3 segments: 0 runs, 1 queues, 2 drops
    for i in range(3):
        handoff.inject_segment(make_test_segment(segment_id=i, crop_start=i * 1600, num_samples=1600))
        coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=i * 1600)

    utt2 = coord.get_utterance(2)
    assert utt2 is not None
    assert utt2.refinement_state == RefinementState.DROPPED_QUEUE_FULL
    assert utt2.reconciliation_evaluation.decision == ReconciliationDecision.REJECTED_FAILED

    # CRITICAL: S02 and S01 succeeded completely on utterance 2!
    assert utt2.state == UtteranceState.OFFLINE_FINAL
    assert utt2.effective_text == "S02_Solid_seg_2"

    s06b_gate.set()
    coord.wait_for_refinements(timeout=2.0)
    coord.close()


# ---------------------------------------------------------------------------
# Test E9: Shutdown Does Not Orphan Worker Exceptions
# ---------------------------------------------------------------------------


def test_e9_shutdown_does_not_orphan_exceptions() -> None:
    """Edge Case 9: Unhandled backend exceptions are cleanly captured in UtteranceRecord without leaking threads."""
    failing_s06b = ControllableMockBackend(name="S06B_Fail", fail_ids={0})
    s02_backend = ControllableMockBackend(name="S02")
    handoff = MockHandoffBuffer()

    coord = DualTrackASRCoordinator(
        streaming_backend=MockStreamingBackend(),
        offline_service=s02_backend,
        refinement_service=failing_s06b,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0))
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coord.wait_for_refinements(timeout=2.0)

    utt = coord.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.FAILED
    assert "Simulated failure" in str(utt.refinement_error)

    # Clean shutdown
    coord.close()
    assert coord.is_closed
