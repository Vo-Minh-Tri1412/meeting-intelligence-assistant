"""Automated unit and integration tests for Phase 7C.4.2: Asynchronous PhoWhisper Integration (Track 3).

Mandatory Test Inventory:
    1. S06B job submitted only once per utterance.
    2. S06B executes asynchronously without blocking S01/S02.
    3. S02 finalizes while S06B remains running.
    4. S06B completion updates only the matching utterance.
    5. Multiple refinements complete out of order without cross-assignment.
    6. Queue capacity is strictly bounded (max_workers + max_queue_size).
    7. Queue saturation drops refinement without blocking audio ingestion.
    8. Queue capacity is released after success.
    9. Queue capacity is released after inference failure.
    10. S06B failure does not corrupt successful S01/S02 output.
    11. S06B completion does not overwrite effective_text (CRITICAL POLICY).
    12. flush() preserves its existing S01/S02 semantics (does not block on refinement).
    13. Explicit refinement waiting works (wait_for_refinements).
    14. Shutdown handles queued and running work according to documented policy (cancellation).
    15. No coordinator/global streaming lock is held during inference.
    16. Disabled/unconfigured S06B preserves current 7C.3 behavior.
"""

from __future__ import annotations

import threading
import time
from typing import Any, List, Optional

import numpy as np
import pytest

from ASR import (
    ASRBackendProtocol,
    ASRRequest,
    ASRResult,
    ASRResultProjector,
    ASRTranscriptionService,
    AsyncRefinementScheduler,
    DualTrackASRCoordinator,
    RefinementConfig,
    RefinementState,
    RefinementSubmissionStatus,
    SpeechSegmentAudio,
    StreamingASRBackendProtocol,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingASRSessionProtocol,
    StreamingSessionState,
    TranscriptEvent,
    TranscriptEventType,
    UtteranceRecord,
    UtteranceState,
)
from VAD.pipeline.contracts import VADSegment
from VAD.pipeline.streaming_handoff import StreamingAudioHandoffBuffer


# ---------------------------------------------------------------------------
# Test Mocks: Streaming Backend, Offline Backend, Refinement Backend
# ---------------------------------------------------------------------------

from tests.test_dual_track_vad_asr_integration import (
    MockStreamingBackend,
    MockStreamingSession,
)


class MockOfflineBackend(ASRBackendProtocol):
    """Deterministic S02 offline backend mock."""

    def __init__(self, prefix: str = "S02_offline") -> None:
        self.prefix = prefix
        self.calls: List[ASRRequest] = []

    @property
    def backend_name(self) -> str:
        return "MockOfflineBackend"

    def transcribe(self, request: ASRRequest) -> ASRResult:
        self.calls.append(request)
        seg_id = request.segment_audio.segment_id
        return ASRResult(
            segment_id=seg_id,
            text=f"{self.prefix}_seg_{seg_id}",
            words=None,
            language="vi",
            backend_name=self.backend_name,
        )


class ControllableRefinementBackend(ASRBackendProtocol):
    """Refinement backend with controllable barriers, delays, and simulated errors."""

    def __init__(
        self,
        prefix: str = "S06B_refinement",
        *,
        delay_s: float = 0.0,
        gate_event: Optional[threading.Event] = None,
        started_event: Optional[threading.Event] = None,
        fail_on_seg_ids: Optional[set[int]] = None,
    ) -> None:
        self.prefix = prefix
        self.delay_s = delay_s
        self.gate_event = gate_event
        self.started_event = started_event
        self.fail_on_seg_ids = fail_on_seg_ids or set()
        self.calls: List[ASRRequest] = []
        self.active_transcriptions = 0
        self.lock = threading.Lock()

    @property
    def backend_name(self) -> str:
        return "ControllableRefinementBackend"

    def transcribe(self, request: ASRRequest) -> ASRResult:
        with self.lock:
            self.active_transcriptions += 1
            self.calls.append(request)

        if self.started_event is not None:
            self.started_event.set()

        try:
            if self.gate_event is not None:
                self.gate_event.wait()

            if self.delay_s > 0.0:
                time.sleep(self.delay_s)

            seg_id = request.segment_audio.segment_id
            if seg_id in self.fail_on_seg_ids:
                raise RuntimeError(f"Simulated PhoWhisper inference failure on seg_{seg_id}")

            return ASRResult(
                segment_id=seg_id,
                text=f"{self.prefix}_seg_{seg_id}",
                words=None,
                language="vi",
                backend_name=self.backend_name,
            )
        finally:
            with self.lock:
                self.active_transcriptions -= 1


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


# ---------------------------------------------------------------------------
# TEST 1: S06B JOB SUBMITTED ONLY ONCE PER UTTERANCE
# ---------------------------------------------------------------------------


def test_01_job_submitted_only_once_per_utterance() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    refine_b = ControllableRefinementBackend()
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0, num_samples=1600, crop_start=0)
    handoff.inject_segment(seg)

    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coordinator.wait_for_refinements(timeout=5.0)

    # Must be submitted exactly once
    assert len(refine_b.calls) == 1
    assert refine_b.calls[0].segment_audio.segment_id == 0

    # Feeding additional audio must not re-submit refinement for utterance 0
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)
    coordinator.wait_for_refinements(timeout=5.0)

    assert len(refine_b.calls) == 1
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 2: S06B EXECUTES ASYNCHRONOUSLY WITHOUT BLOCKING S01/S02
# ---------------------------------------------------------------------------


def test_02_s06b_executes_asynchronously_without_blocking_s01_s02() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()  # Keep S06B blocked
    started = threading.Event()
    refine_b = ControllableRefinementBackend(gate_event=gate, started_event=started)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0, num_samples=1600, crop_start=0)
    handoff.inject_segment(seg)

    t0 = time.monotonic()
    events = coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    feed_duration = time.monotonic() - t0

    # feed_audio must return immediately without waiting for S06B
    assert feed_duration < 0.200

    # Wait until S06B worker has started inference (blocked on gate)
    assert started.wait(timeout=2.0)

    # S01 finalized and S02 offline finalized
    utt = coordinator.get_utterance(0)
    assert utt is not None
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.effective_text == "S02_offline_seg_0"

    # S06B is running in background, blocked on gate
    assert utt.refinement_state == RefinementState.RUNNING

    # Unblock S06B and wait
    gate.set()
    assert coordinator.wait_for_refinements(timeout=5.0)
    assert utt.refinement_state == RefinementState.COMPLETED
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 3: S02 FINALIZES WHILE S06B REMAINS RUNNING
# ---------------------------------------------------------------------------


def test_03_s02_finalizes_while_s06b_remains_running() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()
    started = threading.Event()
    refine_b = ControllableRefinementBackend(gate_event=gate, started_event=started)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    seg = make_test_segment(segment_id=0, num_samples=1600, crop_start=0)
    handoff.inject_segment(seg)

    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    assert started.wait(timeout=2.0)

    utt = coordinator.get_utterance(0)
    assert utt is not None
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.refinement_state == RefinementState.RUNNING

    gate.set()
    coordinator.wait_for_refinements(timeout=5.0)
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 4: S06B COMPLETION UPDATES ONLY THE MATCHING UTTERANCE
# ---------------------------------------------------------------------------


def test_04_s06b_completion_updates_only_matching_utterance() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    refine_b = ControllableRefinementBackend()
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    # Inject two separate segments
    seg0 = make_test_segment(segment_id=0, num_samples=1600, crop_start=0)
    handoff.inject_segment(seg0)
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    seg1 = make_test_segment(segment_id=1, num_samples=1600, crop_start=1600)
    handoff.inject_segment(seg1)
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)

    coordinator.wait_for_refinements(timeout=5.0)

    utt0 = coordinator.get_utterance(0)
    utt1 = coordinator.get_utterance(1)

    assert utt0 is not None and utt1 is not None
    assert utt0.refinement_text == "S06B_refinement_seg_0"
    assert utt1.refinement_text == "S06B_refinement_seg_1"
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 5: MULTIPLE REFINEMENTS COMPLETE OUT OF ORDER WITHOUT CROSS-ASSIGNMENT
# ---------------------------------------------------------------------------


def test_05_multiple_refinements_out_of_order_completion() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate0 = threading.Event()
    gate1 = threading.Event()

    class OutOfOrderBackend(ASRBackendProtocol):
        @property
        def backend_name(self) -> str:
            return "OutOfOrderBackend"

        def transcribe(self, request: ASRRequest) -> ASRResult:
            seg_id = request.segment_audio.segment_id
            if seg_id == 0:
                gate0.wait()
            elif seg_id == 1:
                gate1.wait()
            return ASRResult(
                segment_id=seg_id,
                text=f"CustomRefine_{seg_id}",
                words=None,
                language="vi",
                backend_name=self.backend_name,
            )

    handoff = MockHandoffBuffer()
    # Configure 2 workers so jobs 0 and 1 run concurrently
    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=OutOfOrderBackend(),
        refinement_max_workers=2,
        handoff_buffer=handoff,
    )

    seg0 = make_test_segment(segment_id=0, num_samples=1600, crop_start=0)
    handoff.inject_segment(seg0)
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    seg1 = make_test_segment(segment_id=1, num_samples=1600, crop_start=1600)
    handoff.inject_segment(seg1)
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)

    # Release Job 1 FIRST, then Job 0
    gate1.set()
    time.sleep(0.05)
    gate0.set()

    coordinator.wait_for_refinements(timeout=5.0)

    utt0 = coordinator.get_utterance(0)
    utt1 = coordinator.get_utterance(1)

    assert utt0 is not None and utt1 is not None
    assert utt0.refinement_text == "CustomRefine_0"
    assert utt1.refinement_text == "CustomRefine_1"
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 6: QUEUE CAPACITY IS STRICTLY BOUNDED
# ---------------------------------------------------------------------------


def test_06_queue_capacity_strictly_bounded() -> None:
    scheduler = AsyncRefinementScheduler(
        ASRTranscriptionService(MockOfflineBackend(), ASRResultProjector()),
        max_workers=1,
        max_queue_size=3,
        on_state_change=lambda *args: None,
    )
    assert scheduler.config.max_workers == 1
    assert scheduler.config.max_queue_size == 3
    assert scheduler.total_capacity == 4
    scheduler.shutdown()


# ---------------------------------------------------------------------------
# TEST 7: QUEUE SATURATION DROPS REFINEMENT WITHOUT BLOCKING AUDIO INGESTION
# ---------------------------------------------------------------------------


def test_07_queue_saturation_drops_refinement_without_blocking() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()  # Keeps worker busy
    refine_b = ControllableRefinementBackend(gate_event=gate)
    handoff = MockHandoffBuffer()

    # Total capacity = max_workers(1) + max_queue_size(1) = 2
    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        refinement_max_workers=1,
        refinement_max_queue_size=1,
        handoff_buffer=handoff,
    )

    # Segment 0: fills worker (running) -> outstanding = 1
    handoff.inject_segment(make_test_segment(segment_id=0, num_samples=1600, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    # Segment 1: fills queue (queued) -> outstanding = 2
    handoff.inject_segment(make_test_segment(segment_id=1, num_samples=1600, crop_start=1600))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)

    # Segment 2: capacity saturated (2/2) -> must be DROPPED_QUEUE_FULL immediately
    handoff.inject_segment(make_test_segment(segment_id=2, num_samples=1600, crop_start=3200))
    t0 = time.monotonic()
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=3200)
    ingest_time = time.monotonic() - t0

    # Ingestion was completely non-blocking
    assert ingest_time < 0.100

    utt2 = coordinator.get_utterance(2)
    assert utt2 is not None
    assert utt2.refinement_state == RefinementState.DROPPED_QUEUE_FULL

    # Observable drop event emitted
    events = [e for e in coordinator.get_events() if e.event_type == TranscriptEventType.REFINEMENT_DROPPED]
    assert len(events) == 1
    assert events[0].utterance_id == 2

    # Cleanup
    gate.set()
    coordinator.wait_for_refinements(timeout=5.0)
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 8: QUEUE CAPACITY IS RELEASED AFTER SUCCESS
# ---------------------------------------------------------------------------


def test_08_queue_capacity_released_after_success() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()
    refine_b = ControllableRefinementBackend(gate_event=gate)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        refinement_max_workers=1,
        refinement_max_queue_size=1,
        handoff_buffer=handoff,
    )

    # Fill capacity (1 running, 1 queued)
    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    handoff.inject_segment(make_test_segment(segment_id=1, crop_start=1600))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)

    # Unblock and wait for jobs to finish
    gate.set()
    coordinator.wait_for_refinements(timeout=5.0)

    # Now capacity is completely free (0/2). Submit segment 2: must be ACCEPTED
    handoff.inject_segment(make_test_segment(segment_id=2, crop_start=3200))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=3200)

    coordinator.wait_for_refinements(timeout=5.0)
    utt2 = coordinator.get_utterance(2)
    assert utt2 is not None
    assert utt2.refinement_state == RefinementState.COMPLETED
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 9: QUEUE CAPACITY IS RELEASED AFTER INFERENCE FAILURE
# ---------------------------------------------------------------------------


def test_09_queue_capacity_released_after_inference_failure() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    # Seg 0 fails
    refine_b = ControllableRefinementBackend(fail_on_seg_ids={0})
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        refinement_max_workers=1,
        refinement_max_queue_size=1,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coordinator.wait_for_refinements(timeout=5.0)

    utt0 = coordinator.get_utterance(0)
    assert utt0 is not None
    assert utt0.refinement_state == RefinementState.FAILED

    # Capacity must have been released despite the failure! Submit seg 1:
    handoff.inject_segment(make_test_segment(segment_id=1, crop_start=1600))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)
    coordinator.wait_for_refinements(timeout=5.0)

    utt1 = coordinator.get_utterance(1)
    assert utt1 is not None
    assert utt1.refinement_state == RefinementState.COMPLETED
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 10: S06B FAILURE DOES NOT CORRUPT SUCCESSFUL S01/S02 OUTPUT
# ---------------------------------------------------------------------------


def test_10_s06b_failure_does_not_corrupt_s01_s02_output() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend(prefix="S02_Authoritative")
    refine_b = ControllableRefinementBackend(fail_on_seg_ids={0})
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coordinator.wait_for_refinements(timeout=5.0)

    utt = coordinator.get_utterance(0)
    assert utt is not None
    # Main utterance state remains OFFLINE_FINAL
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.effective_text == "S02_Authoritative_seg_0"
    # Only refinement track is FAILED
    assert utt.refinement_state == RefinementState.FAILED
    assert "Simulated PhoWhisper inference failure" in str(utt.refinement_error)

    # Observable REFINEMENT_FAILED event emitted
    fail_events = [e for e in coordinator.get_events() if e.event_type == TranscriptEventType.REFINEMENT_FAILED]
    assert len(fail_events) == 1
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 11: S06B COMPLETION DOES NOT OVERWRITE EFFECTIVE_TEXT (CRITICAL POLICY)
# ---------------------------------------------------------------------------


def test_11_s06b_completion_does_not_overwrite_effective_text() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend(prefix="S02_Authoritative")
    refine_b = ControllableRefinementBackend(prefix="S06B_Candidate")
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coordinator.wait_for_refinements(timeout=5.0)

    utt = coordinator.get_utterance(0)
    assert utt is not None
    assert utt.refinement_state == RefinementState.COMPLETED
    assert utt.refinement_text == "S06B_Candidate_seg_0"

    # CRITICAL POLICY: effective_text MUST remain S02!
    assert utt.effective_text == "S02_Authoritative_seg_0"
    assert utt.effective_text != utt.refinement_text
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 12: FLUSH() PRESERVES EXISTING S01/S02 SEMANTICS (DOES NOT BLOCK)
# ---------------------------------------------------------------------------


def test_12_flush_does_not_block_on_refinement() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()  # Permanently block S06B
    refine_b = ControllableRefinementBackend(gate_event=gate)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    t0 = time.monotonic()
    flush_events = coordinator.flush()
    flush_duration = time.monotonic() - t0

    # flush() must return immediately without waiting for S06B gate
    assert flush_duration < 0.200

    gate.set()
    coordinator.wait_for_refinements(timeout=5.0)
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 13: EXPLICIT REFINEMENT WAITING WORKS
# ---------------------------------------------------------------------------


def test_13_explicit_refinement_waiting() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()
    refine_b = ControllableRefinementBackend(gate_event=gate)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        handoff_buffer=handoff,
    )

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    # Timed out wait returns False while gate is held
    finished = coordinator.wait_for_refinements(timeout=0.05)
    assert finished is False

    # Once gate is released, wait returns True
    gate.set()
    finished = coordinator.wait_for_refinements(timeout=5.0)
    assert finished is True
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 14: SHUTDOWN HANDLES QUEUED AND RUNNING WORK (CANCELLATION)
# ---------------------------------------------------------------------------


def test_14_shutdown_cancels_queued_jobs() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    gate = threading.Event()
    refine_b = ControllableRefinementBackend(gate_event=gate)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_b,
        refinement_max_workers=1,
        refinement_max_queue_size=4,
        handoff_buffer=handoff,
    )

    # Job 0 runs (blocked on gate)
    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    # Job 1 queued
    handoff.inject_segment(make_test_segment(segment_id=1, crop_start=1600))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=1600)

    utt1 = coordinator.get_utterance(1)
    assert utt1 is not None
    assert utt1.refinement_state == RefinementState.QUEUED

    # Close coordinator in another thread while Job 0 is blocked
    def do_close() -> None:
        coordinator.close()

    close_thread = threading.Thread(target=do_close)
    close_thread.start()

    time.sleep(0.05)
    # Queued job 1 must have been CANCELLED
    assert utt1.refinement_state == RefinementState.CANCELLED

    # Unblock running Job 0 so close_thread can finish
    gate.set()
    close_thread.join(timeout=5.0)
    assert not close_thread.is_alive()


# ---------------------------------------------------------------------------
# TEST 15: NO COORDINATOR/GLOBAL STREAMING LOCK IS HELD DURING INFERENCE
# ---------------------------------------------------------------------------


def test_15_no_coordinator_locks_held_during_inference() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    lock_verified = threading.Event()

    coordinator_ref: list[DualTrackASRCoordinator] = []

    class LockCheckingBackend(ASRBackendProtocol):
        @property
        def backend_name(self) -> str:
            return "LockCheckingBackend"

        def transcribe(self, request: ASRRequest) -> ASRResult:
            coord = coordinator_ref[0]
            # Try acquiring coordinator._lock without blocking
            lock_free = coord._lock.acquire(blocking=False)
            if lock_free:
                coord._lock.release()

            # Try acquiring coordinator._streaming_lock without blocking
            streaming_lock_free = coord._streaming_lock.acquire(blocking=False)
            if streaming_lock_free:
                coord._streaming_lock.release()

            if lock_free and streaming_lock_free:
                lock_verified.set()

            return ASRResult(
                segment_id=request.segment_audio.segment_id,
                text="lock_verified",
                words=None,
                language="vi",
                backend_name=self.backend_name,
            )

    handoff = MockHandoffBuffer()
    coord = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=LockCheckingBackend(),
        handoff_buffer=handoff,
    )
    coordinator_ref.append(coord)

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coord.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)
    coord.wait_for_refinements(timeout=5.0)

    assert lock_verified.is_set(), "Coordinator lock was held during PhoWhisper inference!"
    coord.close()


# ---------------------------------------------------------------------------
# TEST 16: DISABLED/UNCONFIGURED S06B PRESERVES CURRENT 7C.3 BEHAVIOR
# ---------------------------------------------------------------------------


def test_16_disabled_s06b_preserves_7c3_behavior() -> None:
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend()
    handoff = MockHandoffBuffer()

    # Construct without refinement_service (None by default)
    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        handoff_buffer=handoff,
    )

    assert not coordinator.has_refinement
    assert coordinator.refinement_scheduler is None

    handoff.inject_segment(make_test_segment(segment_id=0, crop_start=0))
    coordinator.feed_audio(np.zeros(1600, dtype=np.float32), first_sample_index=0)

    utt = coordinator.get_utterance(0)
    assert utt is not None
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.refinement_state == RefinementState.NOT_REQUESTED
    assert utt.refinement_text is None

    assert coordinator.wait_for_refinements() is True
    coordinator.close()


# ---------------------------------------------------------------------------
# TEST 17: REAL PHOWHISPER S06B REFINEMENT SMOKE TEST (CONDITIONAL)
# ---------------------------------------------------------------------------


import importlib.util
from pathlib import Path
from ASR import PhoWhisperConfig, PhoWhisperOfflineBackend

_REAL_S06B_DIR = Path(__file__).resolve().parents[1] / "ASR_Benchmark" / "Models" / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"
_HAS_FASTER_WHISPER = importlib.util.find_spec("faster_whisper") is not None
_HAS_REAL_S06B = _REAL_S06B_DIR.exists() and (_REAL_S06B_DIR / "model.bin").is_file()


@pytest.mark.skipif(
    not (_HAS_FASTER_WHISPER and _HAS_REAL_S06B),
    reason="Requires faster_whisper package and real S06B ct2_int8 model artifact",
)
def test_17_real_phowhisper_s06b_coordinator_smoke() -> None:
    """Isolated smoke test verifying real S06B refinement on DualTrackASRCoordinator."""
    streaming_b = MockStreamingBackend()
    offline_b = MockOfflineBackend(prefix="S02_RealCoordinator")
    refine_cfg = PhoWhisperConfig(
        model_dir=_REAL_S06B_DIR,
        device="cpu",
        compute_type="int8",
        num_threads=2,
    )
    refine_backend = PhoWhisperOfflineBackend(config=refine_cfg)
    handoff = MockHandoffBuffer()

    coordinator = DualTrackASRCoordinator(
        streaming_backend=streaming_b,
        offline_service=offline_b,
        refinement_service=refine_backend,
        handoff_buffer=handoff,
    )

    # Inject a 1.0s speech segment
    seg = make_test_segment(segment_id=0, num_samples=16000, crop_start=0)
    handoff.inject_segment(seg)

    coordinator.feed_audio(np.zeros(16000, dtype=np.float32), first_sample_index=0)

    # S02 offline should finalize immediately
    utt = coordinator.get_utterance(0)
    assert utt is not None
    assert utt.state == UtteranceState.OFFLINE_FINAL
    assert utt.effective_text == "S02_RealCoordinator_seg_0"

    # Wait for PhoWhisper S06B real inference to complete
    assert coordinator.wait_for_refinements(timeout=15.0)

    # Check S06B refinement results
    assert utt.refinement_state == RefinementState.COMPLETED
    assert isinstance(utt.refinement_text, str)
    assert len(utt.refinement_text) > 0

    # CRITICAL POLICY: effective_text must NOT be overwritten by PhoWhisper!
    assert utt.effective_text == "S02_RealCoordinator_seg_0"

    coordinator.close()
    refine_backend.close()

