"""
tests/test_asr_offline_scheduler.py

Unit and integration tests for Track 2 S02 Bounded Asynchronous Offline Scheduler
and DualTrackASRCoordinator admission control under saturation (Work Package A).
"""
import concurrent.futures
import threading
import time
from typing import Dict, List, Optional

import numpy as np
import pytest

from ASR.contracts import ASRRequest, ASRResult, ProjectedASRResult
from ASR.coordinator import (
    DualTrackASRCoordinator,
    MissingBaselineError,
    TranscriptEvent,
    TranscriptEventType,
    UtteranceRecord,
    UtteranceState,
)
from ASR.offline_scheduler import (
    AsyncOfflineScheduler,
    OfflineConfig,
    OfflineState,
    OfflineSubmissionStatus,
)
from ASR.projector import ASRResultProjector
from ASR.protocol import ASRBackendProtocol
from ASR.service import ASRTranscriptionService
from ASR.streaming_contracts import (
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingSessionState,
)
from ASR.streaming_protocol import StreamingASRBackendProtocol, StreamingASRSessionProtocol
from VAD.pipeline.asr_contracts import SpeechSegmentAudio


from tests.test_dual_track_vad_asr_integration import MockStreamingBackend


# ==============================================================================
# MOCKS AND CONTROLLABLE FIXTURES
# ==============================================================================
class ControllableMockBackend(ASRBackendProtocol):
    """Controllable offline backend that can block until unblocked and record calls."""
    def __init__(self, delay_s: float = 0.0, should_fail: bool = False) -> None:
        self.delay_s = delay_s
        self.should_fail = should_fail
        self.call_count = 0
        self.blocked_event = threading.Event()
        self.unblock_event = threading.Event()
        self.lock = threading.Lock()

    @property
    def model_name(self) -> str:
        return "mock_controllable_backend"

    @property
    def target_sample_rate(self) -> int:
        return 16000

    def transcribe(self, request: ASRRequest) -> ASRResult:
        with self.lock:
            self.call_count += 1
        self.blocked_event.set()
        if not self.unblock_event.is_set():
            if self.delay_s > 0:
                time.sleep(self.delay_s)
            else:
                self.unblock_event.wait(timeout=5.0)

        if self.should_fail:
            raise RuntimeError("Intentional backend inference failure")

        seg_id = request.segment_audio.segment_id
        text = f"Transcribed utterance {seg_id}"
        return ASRResult(
            segment_id=seg_id,
            text=text,
            language="vi",
            backend_name="mock_controllable_backend",
        )


from VAD.pipeline.contracts import VADSegment


def make_dummy_speech_segment(seg_id: int, duration_s: float = 1.0, sr: int = 16000) -> SpeechSegmentAudio:
    n_samples = int(duration_s * sr)
    waveform = np.ones(n_samples, dtype=np.float32) * 0.1
    vad_seg = VADSegment(start_time_s=float(seg_id * duration_s), end_time_s=float((seg_id + 1) * duration_s))
    return SpeechSegmentAudio(
        segment_id=seg_id,
        segment=vad_seg,
        crop_start_sample=seg_id * n_samples,
        crop_end_sample=(seg_id + 1) * n_samples,
        crop_start_time_s=float(seg_id * duration_s),
        crop_end_time_s=float((seg_id + 1) * duration_s),
        sample_rate=sr,
        waveform=waveform,
        is_last=False,
    )


# ==============================================================================
# TESTS
# ==============================================================================
def test_maximum_s02_capacity_never_exceeded() -> None:
    """1. Maximum S02 outstanding capacity (max_workers + max_queue_size) never exceeded."""
    backend = ControllableMockBackend()
    service = ASRTranscriptionService(backend, ASRResultProjector())

    state_log: List[tuple] = []
    def on_change(utt_id, state, raw, proj, err):
        state_log.append((utt_id, state))

    # Total capacity = 1 worker + 2 queue = 3
    scheduler = AsyncOfflineScheduler(
        service,
        max_workers=1,
        max_queue_size=2,
        on_state_change=on_change,
    )
    assert scheduler.total_capacity == 3

    # Submit 3 jobs that block
    s1 = scheduler.schedule(1, make_dummy_speech_segment(1))
    s2 = scheduler.schedule(2, make_dummy_speech_segment(2))
    s3 = scheduler.schedule(3, make_dummy_speech_segment(3))
    assert s1 == OfflineSubmissionStatus.ACCEPTED
    assert s2 == OfflineSubmissionStatus.ACCEPTED
    assert s3 == OfflineSubmissionStatus.ACCEPTED
    assert scheduler.outstanding_count == 3

    # Submit 4th job -> must be rejected immediately without blocking
    s4 = scheduler.schedule(4, make_dummy_speech_segment(4))
    assert s4 == OfflineSubmissionStatus.DROPPED_QUEUE_FULL
    assert scheduler.outstanding_count == 3  # Capacity strictly unchanged

    # Unblock backend and clean up
    backend.unblock_event.set()
    assert scheduler.wait_for_all(timeout=2.0) is True
    assert scheduler.outstanding_count == 0
    scheduler.shutdown(wait=True)


def test_capacity_released_after_success() -> None:
    """3. Capacity released exactly once after success."""
    backend = ControllableMockBackend(delay_s=0.01)
    service = ASRTranscriptionService(backend, ASRResultProjector())
    scheduler = AsyncOfflineScheduler(
        service,
        max_workers=1,
        max_queue_size=1,
        on_state_change=lambda *args: None,
    )
    assert scheduler.total_capacity == 2

    # Fill capacity
    scheduler.schedule(1, make_dummy_speech_segment(1))
    scheduler.schedule(2, make_dummy_speech_segment(2))
    assert scheduler.outstanding_count == 2

    # Wait for completion
    assert scheduler.wait_for_all(timeout=2.0) is True
    assert scheduler.outstanding_count == 0

    # New job can now be accepted
    status = scheduler.schedule(3, make_dummy_speech_segment(3))
    assert status == OfflineSubmissionStatus.ACCEPTED
    assert scheduler.wait_for_all(timeout=2.0) is True
    assert scheduler.outstanding_count == 0
    scheduler.shutdown(wait=True)


def test_capacity_released_after_inference_failure() -> None:
    """4. Capacity released exactly once after backend inference failure."""
    backend = ControllableMockBackend(delay_s=0.001, should_fail=True)
    service = ASRTranscriptionService(backend, ASRResultProjector())

    states: List[OfflineState] = []
    def on_change(utt_id, state, raw, proj, err):
        states.append(state)

    scheduler = AsyncOfflineScheduler(
        service,
        max_workers=1,
        max_queue_size=1,
        on_state_change=on_change,
    )

    scheduler.schedule(1, make_dummy_speech_segment(1))
    scheduler.wait_for_all(timeout=2.0)

    assert OfflineState.FAILED in states
    assert scheduler.outstanding_count == 0

    # Capacity is usable again
    backend.should_fail = False
    status = scheduler.schedule(2, make_dummy_speech_segment(2))
    assert status == OfflineSubmissionStatus.ACCEPTED
    scheduler.wait_for_all(timeout=2.0)
    assert scheduler.outstanding_count == 0
    scheduler.shutdown(wait=True)


def test_capacity_released_after_cancellation() -> None:
    """5. Capacity released after cancellation during shutdown."""
    backend = ControllableMockBackend()
    service = ASRTranscriptionService(backend, ASRResultProjector())

    states: Dict[int, List[OfflineState]] = {}
    def on_change(utt_id, state, raw, proj, err):
        states.setdefault(utt_id, []).append(state)

    scheduler = AsyncOfflineScheduler(
        service,
        max_workers=1,
        max_queue_size=3,
        on_state_change=on_change,
    )

    # Job 1 runs and blocks
    scheduler.schedule(1, make_dummy_speech_segment(1))
    backend.blocked_event.wait(timeout=2.0)

    # Jobs 2 and 3 are queued
    scheduler.schedule(2, make_dummy_speech_segment(2))
    scheduler.schedule(3, make_dummy_speech_segment(3))
    assert scheduler.outstanding_count == 3

    # Shutdown with cancel_queued=True
    backend.unblock_event.set()
    scheduler.shutdown(wait=True, cancel_queued=True)

    # Outstanding count decremented to 0
    assert scheduler.outstanding_count == 0
    # Queued jobs transitioned to CANCELLED
    assert OfflineState.CANCELLED in states.get(2, []) or OfflineState.CANCELLED in states.get(3, [])


def test_duplicate_submission_is_rejected() -> None:
    """8. Duplicate utterance submission is rejected or idempotently handled."""
    backend = ControllableMockBackend()
    service = ASRTranscriptionService(backend, ASRResultProjector())
    scheduler = AsyncOfflineScheduler(
        service,
        max_workers=1,
        max_queue_size=2,
        on_state_change=lambda *args: None,
    )

    s1 = scheduler.schedule(10, make_dummy_speech_segment(10))
    assert s1 == OfflineSubmissionStatus.ACCEPTED

    # Duplicate submission for utterance 10 while running
    s2 = scheduler.schedule(10, make_dummy_speech_segment(10))
    assert s2 == OfflineSubmissionStatus.DUPLICATE

    backend.unblock_event.set()
    scheduler.wait_for_all(timeout=2.0)
    scheduler.shutdown(wait=True)


def test_s02_queue_full_does_not_block_s01_and_preserves_streaming_final() -> None:
    """2 & 6 & 7. S02 queue-full does not block ingestion, preserves S01 output, no false offline final."""
    stream_backend = MockStreamingBackend()
    offline_backend = ControllableMockBackend(delay_s=0.2)
    sr = 16000

    # Coordinator with capacity: 1 worker + 1 queue = 2
    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        async_offline=True,
        max_offline_workers=1,
        max_offline_queue_size=1,
    )

    # Synthesize 3 segments
    seg1 = make_dummy_speech_segment(0, duration_s=0.5, sr=sr)
    seg2 = make_dummy_speech_segment(1, duration_s=0.5, sr=sr)
    seg3 = make_dummy_speech_segment(2, duration_s=0.5, sr=sr)

    # Ingest audio chunks through coordinator handoff and finalize utterances
    t0 = time.perf_counter()
    coord._finalize_utterance_and_advance(seg1)
    coord._finalize_utterance_and_advance(seg2)
    # The 3rd utterance must saturate capacity (1 running + 1 queued = 2)
    coord._finalize_utterance_and_advance(seg3)
    duration = time.perf_counter() - t0

    # Ingestion was non-blocking (< 50 ms despite 200 ms worker delay)
    assert duration < 0.100

    # Check utterance states
    u2 = coord.get_utterance(2)
    assert u2 is not None
    # S02 was dropped due to queue saturation
    assert u2.offline_state == OfflineState.DROPPED_QUEUE_FULL
    assert u2.state == UtteranceState.OFFLINE_DROPPED
    assert u2.is_degraded is True
    assert u2.is_final is True

    # Provenance preserved: No false offline final exists
    assert u2.offline_raw_result is None
    assert u2.offline_projected_result is None

    # S01 streaming final snapshot is preserved as effective_text fallback
    assert u2.effective_text == "mock streaming final transcript"

    # Emitted event is OFFLINE_DROPPED, not OFFLINE_FINAL
    events = [e for e in coord.get_events() if e.utterance_id == 2]
    event_types = [e.event_type for e in events]
    assert TranscriptEventType.OFFLINE_DROPPED in event_types
    assert TranscriptEventType.OFFLINE_FINAL not in event_types

    # Reconciliation contract: Cannot promote S06B without valid S02 baseline
    from ASR.refinement import RefinementState
    u2.refinement_state = RefinementState.COMPLETED
    u2.refinement_raw_result = ASRResult(segment_id=2, text="PhoWhisper refinement candidate")
    with pytest.raises(MissingBaselineError):
        coord.promote_refinement(
            utterance_id=2,
            expected_revision_id="utt-2-rev-1",
            approval_reason="Testing promotion without S02 baseline",
        )

    offline_backend.unblock_event.set()
    coord.flush()
    coord.close()


def test_flush_waits_for_required_s02_work() -> None:
    """9. Flush waits for in-flight S02 jobs to complete and produce authoritative results."""
    stream_backend = MockStreamingBackend()
    offline_backend = ControllableMockBackend(delay_s=0.05)
    sr = 16000

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        async_offline=True,
        max_offline_workers=2,
        max_offline_queue_size=4,
    )

    seg = make_dummy_speech_segment(0, duration_s=0.5, sr=sr)
    coord._finalize_utterance_and_advance(seg)

    # Before flush: offline may be running
    coord.flush()

    # After flush: S02 must be COMPLETED and authoritative
    u0 = coord.get_utterance(0)
    assert u0 is not None
    assert u0.offline_state == OfflineState.COMPLETED
    assert u0.state == UtteranceState.OFFLINE_FINAL
    assert u0.offline_projected_result is not None
    assert "Transcribed utterance" in u0.effective_text

    coord.close()


def test_shutdown_has_no_deadlock() -> None:
    """10. Shutdown cleanly terminates without deadlocks while inference is in flight."""
    stream_backend = MockStreamingBackend()
    offline_backend = ControllableMockBackend(delay_s=0.2)
    sr = 16000

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        async_offline=True,
        max_offline_workers=1,
        max_offline_queue_size=2,
    )

    seg = make_dummy_speech_segment(0, duration_s=0.5, sr=sr)
    coord._finalize_utterance_and_advance(seg)

    # Close coordinator while backend is sleeping in background thread
    t0 = time.perf_counter()
    coord.close()
    elapsed = time.perf_counter() - t0

    # Clean shutdown completed without deadlock
    assert coord.is_closed is True
    assert elapsed < 2.0
