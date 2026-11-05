"""
ASR/coordinator.py

Dual-Track ASR Coordinator (DualTrackASRCoordinator).
Orchestrates Track 1 (Native S01 Zipformer Streaming for low-latency live preview)
and Track 2 (VAD Segmented S02 Zipformer Offline for authoritative finalization)
over a continuous meeting audio stream.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Callable, Dict, List, Optional

import numpy as np

from meeting_audio.asr.contracts import ASRRequest, ASRResult, ProjectedASRResult
from meeting_audio.asr.offline_scheduler import (
    AsyncOfflineScheduler,
    OfflineState,
    OfflineSubmissionStatus,
)
from meeting_audio.asr.projector import ASRResultProjector
from meeting_audio.asr.protocol import ASRBackendProtocol
from meeting_audio.asr.reconciliation import (
    InvalidCandidateError,
    MissingBaselineError,
    PromotionResult,
    ReconciliationDecision,
    ReconciliationEvaluation,
    StaleRevisionError,
    TranscriptRevision,
    UtteranceNotFoundError,
    evaluate_refinement_candidate,
    normalize_for_comparison,
)
from meeting_audio.asr.refinement import (
    AsyncRefinementScheduler,
    RefinementState,
)
from meeting_audio.asr.service import ASRTranscriptionService
from meeting_audio.asr.streaming_contracts import (
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingSessionState,
)
from meeting_audio.asr.streaming_protocol import (
    StreamingASRBackendProtocol,
    StreamingASRSessionProtocol,
)
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio, _as_normalized_float32
from meeting_audio.vad.pipeline.contracts import validate_sample_rate
from meeting_audio.vad.pipeline.ingest import SampleDiscontinuityError
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer


class UtteranceState(str, Enum):
    """Lifecycle state machine for a single speech utterance in dual-track coordination."""
    CREATED = "created"
    STREAMING = "streaming"
    STREAMING_FINAL = "streaming_final"
    OFFLINE_PENDING = "offline_pending"
    OFFLINE_FINAL = "offline_final"
    OFFLINE_FINAL_DEGRADED = "offline_final_degraded"
    OFFLINE_SKIPPED = "offline_skipped"
    OFFLINE_DROPPED = "offline_dropped"
    FAILED = "failed"
    CLOSED = "closed"


class TranscriptEventType(str, Enum):
    """Types of transcript events published by DualTrackASRCoordinator."""
    PARTIAL_REVISION = "partial_revision"
    STREAMING_FINAL = "streaming_final"
    OFFLINE_FINAL = "offline_final"
    OFFLINE_SKIPPED = "offline_skipped"
    OFFLINE_DROPPED = "offline_dropped"
    ERROR = "error"
    REFINEMENT_COMPLETED = "refinement_completed"
    REFINEMENT_FAILED = "refinement_failed"
    REFINEMENT_DROPPED = "refinement_dropped"
    REFINEMENT_CANCELLED = "refinement_cancelled"
    TRANSCRIPT_PROMOTED = "transcript_promoted"


@dataclass(frozen=True, slots=True)
class TranscriptEvent:
    """Ordered transcript notification emitted during dual-track processing."""
    event_type: TranscriptEventType
    utterance_id: int
    segment_id: int
    text: str
    is_final: bool
    track: str                          # "streaming", "offline", "refinement", or "coordinator"
    timestamp_s: float
    revision: int = 0
    projected_result: Optional[ProjectedASRResult] = None
    partial_result: Optional[StreamingASRPartialResult] = None
    final_result: Optional[StreamingASRFinalResult] = None
    error: Optional[str] = None
    refinement_state: Optional[RefinementState] = None
    offline_state: Optional[OfflineState] = None
    revision_id: Optional[str] = None
    approval_reason: Optional[str] = None
    previous_revision_id: Optional[str] = None
    reconciliation_decision: Optional[ReconciliationDecision] = None


@dataclass
class UtteranceRecord:
    """Authoritative state and result container for a single speech utterance."""
    utterance_id: int
    segment_id: int
    session_id: str
    state: UtteranceState = UtteranceState.CREATED
    streaming_session_id: str = ""
    streaming_partials: List[StreamingASRPartialResult] = field(default_factory=list)
    latest_partial: Optional[StreamingASRPartialResult] = None
    streaming_final: Optional[StreamingASRFinalResult] = None
    segment_audio: Optional[SpeechSegmentAudio] = None
    offline_state: OfflineState = OfflineState.NOT_REQUESTED
    offline_request: Optional[ASRRequest] = None
    offline_raw_result: Optional[ASRResult] = None
    offline_projected_result: Optional[ProjectedASRResult] = None
    offline_error: Optional[str] = None
    error: Optional[str] = None
    failed_track: Optional[str] = None
    refinement_state: RefinementState = RefinementState.NOT_REQUESTED
    refinement_raw_result: Optional[ASRResult] = None
    refinement_projected_result: Optional[ProjectedASRResult] = None
    refinement_error: Optional[str] = None
    revisions: List[TranscriptRevision] = field(default_factory=list)
    reconciliation_evaluation: Optional[ReconciliationEvaluation] = None
    promoted_revision: Optional[TranscriptRevision] = None
    effective_revision_id: Optional[str] = None

    @property
    def effective_text(self) -> str:
        """Current authoritative display text for this utterance.

        AUTHORITATIVE RECONCILIATION POLICY (Phase 7C.4.3):
            1. If an explicitly approved refinement revision exists (promoted_revision),
               it becomes the authoritative effective_text.
            2. Otherwise, S02 offline projected/raw result remains authoritative by default.
            3. If S02 was skipped or degraded, S01 streaming final snapshot is used.
            4. If no final result is available, latest streaming partial snapshot is used.
        """
        if self.promoted_revision is not None:
            return self.promoted_revision.raw_text
        if self.offline_projected_result is not None:
            return self.offline_projected_result.text
        if self.offline_raw_result is not None:
            return self.offline_raw_result.text
        if self.streaming_final is not None:
            return self.streaming_final.text
        if self.latest_partial is not None:
            return self.latest_partial.text
        return ""

    @property
    def effective_revision(self) -> Optional[TranscriptRevision]:
        """Currently effective TranscriptRevision object."""
        if self.promoted_revision is not None:
            return self.promoted_revision
        if self.effective_revision_id is not None:
            for rev in reversed(self.revisions):
                if rev.revision_id == self.effective_revision_id:
                    return rev
        return self.revisions[-1] if self.revisions else None

    @property
    def refinement_text(self) -> Optional[str]:
        """Projected or raw transcript produced by Track 3 refinement, if completed."""
        if self.refinement_projected_result is not None:
            return self.refinement_projected_result.text
        if self.refinement_raw_result is not None:
            return self.refinement_raw_result.text
        return None

    @property
    def is_final(self) -> bool:
        return self.state in (
            UtteranceState.OFFLINE_FINAL,
            UtteranceState.OFFLINE_FINAL_DEGRADED,
            UtteranceState.OFFLINE_SKIPPED,
            UtteranceState.OFFLINE_DROPPED,
            UtteranceState.CLOSED,
        )

    @property
    def is_degraded(self) -> bool:
        """True if one track failed while another track produced a usable transcript."""
        return (
            self.state in (UtteranceState.OFFLINE_FINAL_DEGRADED, UtteranceState.OFFLINE_DROPPED)
            or (self.failed_track is not None and bool(self.effective_text))
        )


class DualTrackASRCoordinator:
    """
    Coordinates Multi-Band VAD with Track 1 (Streaming S01) and Track 2 (Offline S02).

     Guarantees:
        1. Single authoritative source sample timeline (monotonic, gap/overlap validated).
        2. Live streaming partials during ongoing speech without VAD segment delay.
        3. Authoritative VAD speech segmentation and S02 offline supersession.
        4. Independent error isolation (streaming error does not block offline, and vice-versa).
        5. Zero cross-utterance transcript mutation or concatenation.
        6. Clean idempotent shutdown and resource management.
    """

    def __init__(
        self,
        streaming_backend: StreamingASRBackendProtocol,
        offline_service: ASRTranscriptionService | ASRBackendProtocol,
        *,
        refinement_service: Optional[ASRTranscriptionService | ASRBackendProtocol] = None,
        refinement_max_workers: int = 1,
        refinement_max_queue_size: int = 4,
        sample_rate: int = 16000,
        session_id: Optional[str] = None,
        handoff_buffer: Optional[StreamingAudioHandoffBuffer] = None,
        async_offline: bool = False,
        max_offline_workers: int = 2,
        max_offline_queue_size: int = 4,
        streaming_chunk_samples: Optional[int] = None,
        event_listener: Optional[Callable[[TranscriptEvent], None]] = None,
        close_backends: bool = False,
    ) -> None:
        self._sample_rate = validate_sample_rate(sample_rate)
        self._session_id = str(session_id or f"session_{id(self):x}")

        if not isinstance(streaming_backend, StreamingASRBackendProtocol):
            raise TypeError("streaming_backend must implement StreamingASRBackendProtocol")
        self._streaming_backend = streaming_backend
        self._close_backends = close_backends

        if isinstance(offline_service, ASRTranscriptionService):
            self._offline_service = offline_service
        elif isinstance(offline_service, ASRBackendProtocol):
            self._offline_service = ASRTranscriptionService(offline_service, ASRResultProjector())
        else:
            raise TypeError("offline_service must be an ASRTranscriptionService or implement ASRBackendProtocol")

        if refinement_service is not None:
            if isinstance(refinement_service, ASRTranscriptionService):
                self._refinement_service: Optional[ASRTranscriptionService] = refinement_service
            elif isinstance(refinement_service, ASRBackendProtocol):
                self._refinement_service = ASRTranscriptionService(refinement_service, ASRResultProjector())
            else:
                raise TypeError(
                    "refinement_service must be an ASRTranscriptionService or implement ASRBackendProtocol"
                )
            self._refinement_max_workers = refinement_max_workers
            self._refinement_max_queue_size = refinement_max_queue_size
            self._refinement_scheduler: Optional[AsyncRefinementScheduler] = AsyncRefinementScheduler(
                self._refinement_service,
                max_workers=refinement_max_workers,
                max_queue_size=refinement_max_queue_size,
                on_state_change=self._on_refinement_state_change,
            )
        else:
            self._refinement_service = None
            self._refinement_scheduler = None
            self._refinement_max_workers = refinement_max_workers
            self._refinement_max_queue_size = refinement_max_queue_size

        if handoff_buffer is not None:
            if handoff_buffer.sample_rate != self._sample_rate:
                raise ValueError(
                    f"handoff_buffer.sample_rate={handoff_buffer.sample_rate} != "
                    f"coordinator sample_rate={self._sample_rate}."
                )
            self._handoff_buffer = handoff_buffer
        else:
            self._handoff_buffer = StreamingAudioHandoffBuffer(sample_rate=self._sample_rate)

        self._async_offline = bool(async_offline)
        if isinstance(max_offline_workers, bool) or not isinstance(max_offline_workers, int) or max_offline_workers < 1:
            raise ValueError(f"max_offline_workers must be an int >= 1, got {max_offline_workers!r}.")
        self._max_offline_workers = max_offline_workers

        if isinstance(max_offline_queue_size, bool) or not isinstance(max_offline_queue_size, int) or max_offline_queue_size < 1:
            raise ValueError(f"max_offline_queue_size must be an int >= 1, got {max_offline_queue_size!r}.")
        self._max_offline_queue_size = max_offline_queue_size

        if streaming_chunk_samples is None:
            # Default chunk step: 320 ms (5120 samples @ 16k, 2560 samples @ 8k)
            self._streaming_chunk_samples = int(round(0.320 * self._sample_rate))
        else:
            if (
                isinstance(streaming_chunk_samples, bool)
                or not isinstance(streaming_chunk_samples, int)
                or streaming_chunk_samples < 80
            ):
                raise ValueError(
                    f"streaming_chunk_samples must be an int >= 80, got {streaming_chunk_samples!r}."
                )
            self._streaming_chunk_samples = streaming_chunk_samples

        self._event_listener = event_listener

        # Thread synchronization
        self._lock = threading.RLock()
        self._streaming_lock = threading.RLock()
        # Serialize ingestion/lifecycle, while worker callbacks only need _lock.
        self._lifecycle_lock = threading.RLock()

        # Scheduler for asynchronous offline transcription (bounded admission)
        if self._async_offline:
            self._offline_scheduler: Optional[AsyncOfflineScheduler] = AsyncOfflineScheduler(
                self._offline_service,
                max_workers=self._max_offline_workers,
                max_queue_size=self._max_offline_queue_size,
                on_state_change=self._on_offline_state_change,
            )
        else:
            self._offline_scheduler = None

        # Tracking state
        self._utterances: Dict[int, UtteranceRecord] = {}
        self._events: List[TranscriptEvent] = []
        self._active_utterance_id: int = 0
        self._next_expected_sample: int = 0
        self._source_samples_processed: int = 0
        self._is_closed: bool = False

        # Create initial streaming session for Utterance 0
        self._current_stream_session: StreamingASRSessionProtocol = self._create_utterance_stream_session(
            self._active_utterance_id, start_sample=0
        )
        self._utterances[self._active_utterance_id] = UtteranceRecord(
            utterance_id=self._active_utterance_id,
            segment_id=self._active_utterance_id,
            session_id=self._session_id,
            state=UtteranceState.CREATED,
            streaming_session_id=self._current_stream_session.session_id,
        )

    # ------------------------------------------------------------------ properties
    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def session_id(self) -> str:
        return self._session_id

    @property
    def next_expected_sample(self) -> int:
        with self._lock:
            return self._next_expected_sample

    @property
    def source_samples_processed(self) -> int:
        with self._lock:
            return self._source_samples_processed

    @property
    def active_utterance_id(self) -> int:
        with self._lock:
            return self._active_utterance_id

    @property
    def is_closed(self) -> bool:
        with self._lock:
            return self._is_closed

    @property
    def handoff_buffer(self) -> StreamingAudioHandoffBuffer:
        return self._handoff_buffer

    @property
    def offline_service(self) -> ASRTranscriptionService:
        return self._offline_service

    @property
    def offline_scheduler(self) -> Optional[AsyncOfflineScheduler]:
        return self._offline_scheduler

    @property
    def max_offline_queue_size(self) -> int:
        return self._max_offline_queue_size

    @property
    def refinement_service(self) -> Optional[ASRTranscriptionService]:
        return self._refinement_service

    @property
    def refinement_scheduler(self) -> Optional[AsyncRefinementScheduler]:
        return self._refinement_scheduler

    @property
    def has_refinement(self) -> bool:
        return self._refinement_scheduler is not None

    # ------------------------------------------------------------------ audio feeding
    def feed_audio(
        self,
        samples: np.ndarray,
        first_sample_index: Optional[int] = None,
    ) -> List[TranscriptEvent]:
        """
        Accept contiguous source audio chunk and dispatch synchronously to VAD and S01 Streaming.
        Returns all newly generated TranscriptEvents.
        """
        with self._lifecycle_lock, self._lock:
            if self._is_closed:
                raise RuntimeError("DualTrackASRCoordinator is closed; cannot feed audio.")

            if first_sample_index is None:
                first_sample_index = self._next_expected_sample

            audio = _as_normalized_float32(samples)
            if len(audio) == 0:
                return []

            if first_sample_index != self._next_expected_sample:
                raise SampleDiscontinuityError(self._next_expected_sample, first_sample_index)

            new_events: List[TranscriptEvent] = []

            # Slice large chunks into streaming steps so VAD segment boundaries fire at temporal resolution
            step = self._streaming_chunk_samples
            n_samples = len(audio)

            for offset in range(0, n_samples, step):
                sub_audio = audio[offset : offset + step]
                sub_start_idx = first_sample_index + offset

                events = self._process_streaming_step(sub_audio, sub_start_idx)
                new_events.extend(events)

            return new_events

    def _feed_streaming_chunk(
        self,
        chunk: np.ndarray,
        first_sample_index: int,
    ) -> List[TranscriptEvent]:
        """Feed a contiguous chunk into the active streaming session and record partial events."""
        events: List[TranscriptEvent] = []
        if len(chunk) == 0:
            return events

        utt_id = self._active_utterance_id
        utt = self._utterances[utt_id]

        if utt.state == UtteranceState.CREATED:
            utt.state = UtteranceState.STREAMING

        if self._current_stream_session.state == StreamingSessionState.ACTIVE:
            try:
                partial = self._current_stream_session.accept_audio_chunk(
                    chunk,
                    sample_rate=self._sample_rate,
                    first_sample_index=first_sample_index,
                )
                if partial.text:
                    last_text = utt.latest_partial.text if utt.latest_partial else ""
                    if partial.text != last_text:
                        utt.streaming_partials.append(partial)
                        utt.latest_partial = partial
                        evt = TranscriptEvent(
                            event_type=TranscriptEventType.PARTIAL_REVISION,
                            utterance_id=utt_id,
                            segment_id=utt.segment_id,
                            text=partial.text,
                            is_final=False,
                            track="streaming",
                            timestamp_s=float(first_sample_index / self._sample_rate),
                            revision=partial.revision,
                            partial_result=partial,
                        )
                        events.append(evt)
                        self._record_and_dispatch_event(evt)
            except Exception as exc:
                utt.error = str(exc)
                utt.failed_track = "streaming"
                utt.state = UtteranceState.FAILED
                err_evt = TranscriptEvent(
                    event_type=TranscriptEventType.ERROR,
                    utterance_id=utt_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=False,
                    track="streaming",
                    timestamp_s=float(first_sample_index / self._sample_rate),
                    error=f"Streaming error: {exc}",
                )
                events.append(err_evt)
                self._record_and_dispatch_event(err_evt)

        return events

    def _process_streaming_step(
        self,
        sub_audio: np.ndarray,
        sub_start_idx: int,
    ) -> List[TranscriptEvent]:
        """Process one temporal sub-chunk across VAD handoff and S01 streaming with sample-accurate boundary routing."""
        step_events: List[TranscriptEvent] = []
        sub_end_idx = sub_start_idx + len(sub_audio)

        # 1. Feed VAD handoff buffer
        new_segments = self._handoff_buffer.feed(sub_audio, first_sample_index=sub_start_idx)

        # 2. Coordinate streaming audio and finalized VAD speech boundaries
        with self._streaming_lock:
            if not new_segments:
                # No segment boundary finalized in this sub-chunk: feed sub_audio directly to active session
                events = self._feed_streaming_chunk(sub_audio, sub_start_idx)
                step_events.extend(events)
            else:
                # One or more segment boundaries finalized in this step
                for seg_audio in new_segments:
                    cut_sample = seg_audio.crop_end_sample
                    sess_curr = self._current_stream_session.next_sample_index

                    # If cut_sample is ahead of session's current position, feed up to cut_sample
                    if cut_sample > sess_curr:
                        feed_start = sess_curr
                        feed_end = min(cut_sample, sub_end_idx)
                        if feed_end > feed_start and feed_start >= sub_start_idx:
                            chunk_to_feed = sub_audio[feed_start - sub_start_idx : feed_end - sub_start_idx]
                            events = self._feed_streaming_chunk(chunk_to_feed, feed_start)
                            step_events.extend(events)

                    # Finalize current utterance and advance to next utterance starting at cut_sample
                    seg_events = self._finalize_utterance_and_advance(seg_audio, next_start_sample=cut_sample)
                    step_events.extend(seg_events)

                    # If cut_sample was in the buffered history before sess_curr,
                    # replay the retained tail [cut_sample, sess_curr) into the new session
                    new_sess_curr = self._current_stream_session.next_sample_index
                    if sess_curr > cut_sample and new_sess_curr == cut_sample:
                        replay_audio = self._handoff_buffer.get_audio_slice(cut_sample, sess_curr)
                        if len(replay_audio) > 0:
                            events = self._feed_streaming_chunk(replay_audio, cut_sample)
                            step_events.extend(events)

                # Feed any remaining audio in sub_audio after the last finalized boundary
                sess_now = self._current_stream_session.next_sample_index
                if sess_now < sub_end_idx and sess_now >= sub_start_idx:
                    remaining_chunk = sub_audio[sess_now - sub_start_idx :]
                    events = self._feed_streaming_chunk(remaining_chunk, sess_now)
                    step_events.extend(events)

            # Advance coordinator source sample counters
            self._next_expected_sample = sub_end_idx
            self._source_samples_processed += len(sub_audio)

        return step_events

    def _finalize_utterance_and_advance(
        self,
        seg_audio: SpeechSegmentAudio,
        next_start_sample: Optional[int] = None,
    ) -> List[TranscriptEvent]:
        """Finalize active S01 streaming session for current utterance and schedule S02 offline."""
        events: List[TranscriptEvent] = []
        utt_id = self._active_utterance_id
        utt = self._utterances[utt_id]

        utt.segment_audio = seg_audio
        utt.segment_id = seg_audio.segment_id

        # Finalize streaming session
        if self._current_stream_session.state == StreamingSessionState.ACTIVE:
            try:
                fin_result = self._current_stream_session.finalize()
                utt.streaming_final = fin_result
                if utt.state != UtteranceState.FAILED:
                    utt.state = UtteranceState.STREAMING_FINAL
                rev_s01: Optional[TranscriptRevision] = None
                if fin_result.text and not utt.revisions:
                    rev_id = f"utt-{utt_id}-rev-1"
                    rev_s01 = TranscriptRevision(
                        revision_id=rev_id,
                        utterance_id=utt_id,
                        source_track="S01",
                        raw_text=fin_result.text,
                        normalized_text=normalize_for_comparison(fin_result.text),
                        created_at_s=seg_audio.crop_start_time_s,
                        sequence_number=1,
                        parent_revision_id=None,
                        promotion_status="streaming_preview",
                        is_promoted=False,
                    )
                    utt.revisions.append(rev_s01)
                    utt.effective_revision_id = rev_id
                st_evt = TranscriptEvent(
                    event_type=TranscriptEventType.STREAMING_FINAL,
                    utterance_id=utt_id,
                    segment_id=seg_audio.segment_id,
                    text=fin_result.text,
                    is_final=True,
                    track="streaming",
                    timestamp_s=seg_audio.crop_start_time_s,
                    final_result=fin_result,
                    revision_id=rev_s01.revision_id if rev_s01 else None,
                    revision=rev_s01.sequence_number if rev_s01 else 0,
                )
                events.append(st_evt)
                self._record_and_dispatch_event(st_evt)
            except Exception as exc:
                utt.error = str(exc)
                utt.failed_track = "streaming"
                utt.state = UtteranceState.FAILED
                err_evt = TranscriptEvent(
                    event_type=TranscriptEventType.ERROR,
                    utterance_id=utt_id,
                    segment_id=seg_audio.segment_id,
                    text=utt.effective_text,
                    is_final=True,
                    track="streaming",
                    timestamp_s=seg_audio.crop_start_time_s,
                    error=f"Streaming finalization error: {exc}",
                )
                events.append(err_evt)
                self._record_and_dispatch_event(err_evt)

        # Dispatch segment to Track 2 (S02 offline)
        if utt.state != UtteranceState.FAILED:
            utt.state = UtteranceState.OFFLINE_PENDING
        if self._async_offline and self._offline_scheduler is not None:
            sub_status = self._offline_scheduler.schedule(utt_id, seg_audio)
            if sub_status == OfflineSubmissionStatus.DROPPED_QUEUE_FULL:
                # Saturation handled in callback, retrieve emitted drop event
                drop_evts = [
                    e for e in self._events
                    if e.utterance_id == utt_id and e.event_type == TranscriptEventType.OFFLINE_DROPPED
                ]
                if drop_evts:
                    events.append(drop_evts[-1])
            elif sub_status == OfflineSubmissionStatus.ACCEPTED:
                utt.offline_state = OfflineState.QUEUED
        else:
            offline_events = self._execute_offline_transcription(utt_id, seg_audio)
            events.extend(offline_events)

        # Dispatch segment to Track 3 (S06B refinement) asynchronously if configured
        if self._refinement_scheduler is not None and seg_audio is not None:
            if utt.refinement_state == RefinementState.NOT_REQUESTED:
                self._refinement_scheduler.schedule(utt_id, seg_audio)

        # Advance utterance counter and reset streaming session for next utterance
        self._active_utterance_id += 1
        next_id = self._active_utterance_id
        next_session_id = f"{self._session_id}_stream_utt_{next_id}"

        target_start = (
            int(next_start_sample)
            if next_start_sample is not None
            else int(seg_audio.crop_end_sample)
        )

        try:
            self._current_stream_session.reset(
                sample_rate=self._sample_rate,
                start_sample=target_start,
            )
        except Exception:
            self._current_stream_session = self._create_utterance_stream_session(
                next_id, start_sample=target_start
            )

        self._utterances[next_id] = UtteranceRecord(
            utterance_id=next_id,
            segment_id=next_id,
            session_id=self._session_id,
            state=UtteranceState.CREATED,
            streaming_session_id=next_session_id,
        )

        return events

    def _execute_offline_transcription(
        self,
        utterance_id: int,
        segment_audio: SpeechSegmentAudio,
    ) -> List[TranscriptEvent]:
        """Perform Track 2 offline transcription synchronously and project to source timeline."""
        events: List[TranscriptEvent] = []
        with self._lock:
            utt = self._utterances[utterance_id]
            utt.offline_state = OfflineState.RUNNING

        try:
            raw_result, projected_result = self._offline_service.process_segment(segment_audio)
            with self._lock:
                utt = self._utterances[utterance_id]
                utt.offline_state = OfflineState.COMPLETED
                utt.offline_raw_result = raw_result
                utt.offline_projected_result = projected_result

                # Check for short-input skip (e.g. < 100 ms duration returning empty string)
                if raw_result.text == "" and segment_audio.duration_s < 0.100:
                    utt.state = UtteranceState.OFFLINE_SKIPPED
                    evt = TranscriptEvent(
                        event_type=TranscriptEventType.OFFLINE_SKIPPED,
                        utterance_id=utterance_id,
                        segment_id=segment_audio.segment_id,
                        text="",
                        is_final=True,
                        track="offline",
                        timestamp_s=segment_audio.crop_start_time_s,
                        projected_result=projected_result,
                        offline_state=OfflineState.COMPLETED,
                    )
                else:
                    if utt.failed_track == "streaming" or utt.state == UtteranceState.FAILED:
                        utt.state = UtteranceState.OFFLINE_FINAL_DEGRADED
                    else:
                        utt.state = UtteranceState.OFFLINE_FINAL

                    rev_s02: Optional[TranscriptRevision] = None
                    if projected_result.text:
                        rev_seq = len(utt.revisions) + 1
                        parent_rev = utt.effective_revision_id
                        rev_s02 = TranscriptRevision(
                            revision_id=f"utt-{utterance_id}-rev-{rev_seq}",
                            utterance_id=utterance_id,
                            source_track="S02",
                            raw_text=projected_result.text,
                            normalized_text=normalize_for_comparison(projected_result.text),
                            created_at_s=segment_audio.crop_start_time_s,
                            sequence_number=rev_seq,
                            parent_revision_id=parent_rev,
                            promotion_status="authoritative_default",
                            is_promoted=False,
                            projected_result=projected_result,
                            raw_result=raw_result,
                        )
                        utt.revisions.append(rev_s02)
                        utt.effective_revision_id = rev_s02.revision_id

                        # Re-evaluate refinement if S06B had finished before S02
                        if utt.refinement_state == RefinementState.COMPLETED and utt.refinement_text:
                            s01_text = utt.streaming_final.text if utt.streaming_final is not None else None
                            utt.reconciliation_evaluation = evaluate_refinement_candidate(
                                s02_text=projected_result.text,
                                s06b_text=utt.refinement_text,
                                s01_text=s01_text,
                                refinement_state=utt.refinement_state,
                                evaluated_at_s=segment_audio.crop_start_time_s,
                            )

                    evt = TranscriptEvent(
                        event_type=TranscriptEventType.OFFLINE_FINAL,
                        utterance_id=utterance_id,
                        segment_id=segment_audio.segment_id,
                        text=projected_result.text,
                        is_final=True,
                        track="offline",
                        timestamp_s=segment_audio.crop_start_time_s,
                        projected_result=projected_result,
                        error=utt.error,
                        revision_id=rev_s02.revision_id if rev_s02 else None,
                        revision=rev_s02.sequence_number if rev_s02 else 0,
                        offline_state=OfflineState.COMPLETED,
                    )
                events.append(evt)
                self._record_and_dispatch_event(evt)
        except Exception as exc:
            with self._lock:
                utt = self._utterances[utterance_id]
                utt.offline_state = OfflineState.FAILED
                utt.offline_error = str(exc)
                utt.error = str(exc)
                utt.failed_track = "offline"
                utt.state = UtteranceState.FAILED
                err_evt = TranscriptEvent(
                    event_type=TranscriptEventType.ERROR,
                    utterance_id=utterance_id,
                    segment_id=segment_audio.segment_id,
                    text=utt.effective_text,
                    is_final=True,
                    track="offline",
                    timestamp_s=segment_audio.crop_start_time_s,
                    error=f"Offline ASR error: {exc}",
                    offline_state=OfflineState.FAILED,
                )
                events.append(err_evt)
        return events

    def _on_offline_state_change(
        self,
        utterance_id: int,
        state: OfflineState,
        raw_result: Optional[ASRResult],
        projected_result: Optional[ProjectedASRResult],
        error: Optional[str],
    ) -> None:
        """Callback invoked by AsyncOfflineScheduler when an offline job transitions state."""
        with self._lock:
            utt = self._utterances.get(utterance_id)
            if utt is None:
                return

            utt.offline_state = state
            if raw_result is not None:
                utt.offline_raw_result = raw_result
            if projected_result is not None:
                utt.offline_projected_result = projected_result
            if error is not None:
                utt.offline_error = error

            timestamp = (
                projected_result.crop_start_time_s
                if projected_result is not None
                else (utt.segment_audio.crop_start_time_s if utt.segment_audio else 0.0)
            )

            if state == OfflineState.COMPLETED and raw_result is not None and projected_result is not None:
                dur = utt.segment_audio.duration_s if utt.segment_audio else 0.0
                if raw_result.text == "" and dur < 0.100:
                    utt.state = UtteranceState.OFFLINE_SKIPPED
                    evt = TranscriptEvent(
                        event_type=TranscriptEventType.OFFLINE_SKIPPED,
                        utterance_id=utterance_id,
                        segment_id=utt.segment_id,
                        text="",
                        is_final=True,
                        track="offline",
                        timestamp_s=timestamp,
                        projected_result=projected_result,
                        offline_state=state,
                    )
                    self._record_and_dispatch_event(evt)
                else:
                    if utt.failed_track == "streaming" or utt.state == UtteranceState.FAILED:
                        utt.state = UtteranceState.OFFLINE_FINAL_DEGRADED
                    else:
                        utt.state = UtteranceState.OFFLINE_FINAL

                    rev_s02: Optional[TranscriptRevision] = None
                    if projected_result.text:
                        rev_seq = len(utt.revisions) + 1
                        parent_rev = utt.effective_revision_id
                        rev_s02 = TranscriptRevision(
                            revision_id=f"utt-{utterance_id}-rev-{rev_seq}",
                            utterance_id=utterance_id,
                            source_track="S02",
                            raw_text=projected_result.text,
                            normalized_text=normalize_for_comparison(projected_result.text),
                            created_at_s=timestamp,
                            sequence_number=rev_seq,
                            parent_revision_id=parent_rev,
                            promotion_status="authoritative_default",
                            is_promoted=False,
                            projected_result=projected_result,
                            raw_result=raw_result,
                        )
                        utt.revisions.append(rev_s02)
                        utt.effective_revision_id = rev_s02.revision_id

                        if utt.refinement_state == RefinementState.COMPLETED and utt.refinement_text:
                            s01_text = utt.streaming_final.text if utt.streaming_final is not None else None
                            utt.reconciliation_evaluation = evaluate_refinement_candidate(
                                s02_text=projected_result.text,
                                s06b_text=utt.refinement_text,
                                s01_text=s01_text,
                                refinement_state=utt.refinement_state,
                                evaluated_at_s=timestamp,
                            )

                    evt = TranscriptEvent(
                        event_type=TranscriptEventType.OFFLINE_FINAL,
                        utterance_id=utterance_id,
                        segment_id=utt.segment_id,
                        text=projected_result.text,
                        is_final=True,
                        track="offline",
                        timestamp_s=timestamp,
                        projected_result=projected_result,
                        error=utt.error,
                        revision_id=rev_s02.revision_id if rev_s02 else None,
                        revision=rev_s02.sequence_number if rev_s02 else 0,
                        offline_state=state,
                    )
                    self._record_and_dispatch_event(evt)

            elif state == OfflineState.FAILED:
                utt.error = error
                utt.failed_track = "offline"
                if utt.streaming_final is not None:
                    utt.state = UtteranceState.OFFLINE_FINAL_DEGRADED
                else:
                    utt.state = UtteranceState.FAILED
                err_evt = TranscriptEvent(
                    event_type=TranscriptEventType.ERROR,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=True,
                    track="offline",
                    timestamp_s=timestamp,
                    error=f"Offline ASR error: {error}",
                    offline_state=state,
                )
                self._record_and_dispatch_event(err_evt)

            elif state in (OfflineState.DROPPED_QUEUE_FULL, OfflineState.CANCELLED):
                utt.error = error or (
                    "Offline S02 queue capacity saturated; job dropped"
                    if state == OfflineState.DROPPED_QUEUE_FULL
                    else "Offline S02 job cancelled"
                )
                utt.failed_track = "offline"
                utt.state = UtteranceState.OFFLINE_DROPPED
                drop_evt = TranscriptEvent(
                    event_type=TranscriptEventType.OFFLINE_DROPPED,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=True,
                    track="offline",
                    timestamp_s=timestamp,
                    error=utt.error,
                    offline_state=state,
                )
                self._record_and_dispatch_event(drop_evt)

    def _create_utterance_stream_session(
        self,
        utterance_id: int,
        start_sample: int = 0,
    ) -> StreamingASRSessionProtocol:
        """Create an isolated streaming session for a single utterance."""
        sess_id = f"{self._session_id}_stream_utt_{utterance_id}"
        return self._streaming_backend.create_session(
            session_id=sess_id,
            sample_rate=self._sample_rate,
            start_sample=start_sample,
        )

    def _on_refinement_state_change(
        self,
        utterance_id: int,
        state: RefinementState,
        raw_result: Optional[ASRResult],
        projected_result: Optional[ProjectedASRResult],
        error: Optional[str],
    ) -> None:
        """Callback invoked by AsyncRefinementScheduler when a refinement job transitions state."""
        with self._lock:
            utt = self._utterances.get(utterance_id)
            if utt is None:
                return

            utt.refinement_state = state
            if raw_result is not None:
                utt.refinement_raw_result = raw_result
            if projected_result is not None:
                utt.refinement_projected_result = projected_result
            if error is not None:
                utt.refinement_error = error

            timestamp = (
                projected_result.crop_start_time_s
                if projected_result is not None
                else (utt.segment_audio.crop_start_time_s if utt.segment_audio else 0.0)
            )

            s02_text = (
                utt.offline_projected_result.text
                if utt.offline_projected_result is not None
                else (utt.offline_raw_result.text if utt.offline_raw_result is not None else "")
            )
            s06b_text = (
                projected_result.text
                if projected_result is not None
                else (raw_result.text if raw_result is not None else "")
            )
            s01_text = utt.streaming_final.text if utt.streaming_final is not None else None
            eval_result = evaluate_refinement_candidate(
                s02_text=s02_text,
                s06b_text=s06b_text,
                s01_text=s01_text,
                refinement_state=state,
                error=error,
                evaluated_at_s=timestamp,
            )
            utt.reconciliation_evaluation = eval_result

            if state == RefinementState.COMPLETED:
                evt = TranscriptEvent(
                    event_type=TranscriptEventType.REFINEMENT_COMPLETED,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=projected_result.text if projected_result else (raw_result.text if raw_result else ""),
                    is_final=False,
                    track="refinement",
                    timestamp_s=timestamp,
                    projected_result=projected_result,
                    refinement_state=state,
                    reconciliation_decision=eval_result.decision,
                )
                self._record_and_dispatch_event(evt)
            elif state == RefinementState.FAILED:
                evt = TranscriptEvent(
                    event_type=TranscriptEventType.REFINEMENT_FAILED,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=False,
                    track="refinement",
                    timestamp_s=timestamp,
                    error=f"Refinement error: {error}",
                    refinement_state=state,
                    reconciliation_decision=eval_result.decision,
                )
                self._record_and_dispatch_event(evt)
            elif state == RefinementState.DROPPED_QUEUE_FULL:
                evt = TranscriptEvent(
                    event_type=TranscriptEventType.REFINEMENT_DROPPED,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=False,
                    track="refinement",
                    timestamp_s=timestamp,
                    error="Refinement queue full; submission dropped",
                    refinement_state=state,
                    reconciliation_decision=eval_result.decision,
                )
                self._record_and_dispatch_event(evt)
            elif state == RefinementState.CANCELLED:
                evt = TranscriptEvent(
                    event_type=TranscriptEventType.REFINEMENT_CANCELLED,
                    utterance_id=utterance_id,
                    segment_id=utt.segment_id,
                    text=utt.effective_text,
                    is_final=False,
                    track="refinement",
                    timestamp_s=timestamp,
                    error="Refinement job cancelled",
                    refinement_state=state,
                    reconciliation_decision=eval_result.decision,
                )
                self._record_and_dispatch_event(evt)

    def _record_and_dispatch_event(self, event: TranscriptEvent) -> None:
        """Record event in internal log and invoke optional listener callback."""
        self._events.append(event)
        if self._event_listener is not None:
            try:
                self._event_listener(event)
            except Exception:
                pass

    # ------------------------------------------------------------------ flush & lifecycle
    def flush(self) -> List[TranscriptEvent]:
        with self._lifecycle_lock:
            return self._flush()

    def _flush(self) -> List[TranscriptEvent]:
        """
        Finalize all buffered audio, flush VAD, finalize S01, and drain pending offline tasks.
        """
        with self._lock:
            if self._is_closed:
                return []

            flush_events: List[TranscriptEvent] = []

            # 1. Flush handoff buffer -> emits any remaining SpeechSegmentAudio
            tail_segments = self._handoff_buffer.flush()

            for seg_audio in tail_segments:
                seg_events = self._finalize_utterance_and_advance(
                    seg_audio, next_start_sample=seg_audio.crop_end_sample
                )
                flush_events.extend(seg_events)

            # 2. If no tail segments were produced, check if active streaming session has unfinalized speech
            with self._streaming_lock:
                utt_id = self._active_utterance_id
                utt = self._utterances.get(utt_id)
                if (utt and self._current_stream_session.state == StreamingSessionState.ACTIVE
                        and self._current_stream_session.total_source_samples > 0):
                    try:
                        fin_result = self._current_stream_session.finalize()
                        utt.streaming_final = fin_result
                        if utt.state != UtteranceState.FAILED:
                            utt.state = UtteranceState.STREAMING_FINAL
                        if fin_result.text:
                            st_evt = TranscriptEvent(
                                event_type=TranscriptEventType.STREAMING_FINAL,
                                utterance_id=utt_id,
                                segment_id=utt.segment_id,
                                text=fin_result.text,
                                is_final=True,
                                track="streaming",
                                timestamp_s=float(self._next_expected_sample / self._sample_rate),
                                final_result=fin_result,
                            )
                            flush_events.append(st_evt)
                            self._record_and_dispatch_event(st_evt)
                    except Exception as exc:
                        utt.error = str(exc)
                        utt.failed_track = "streaming"
                        utt.state = UtteranceState.FAILED

        # 3. If async offline is enabled, wait for all pending offline jobs to complete outside self._lock
        if self._async_offline and self._offline_scheduler is not None:
            self._offline_scheduler.wait_for_all(timeout=30.0)

        return flush_events

    def wait_for_offline(self, timeout: Optional[float] = 30.0) -> bool:
        """
        Explicitly wait for all pending and running Track 2 offline transcription jobs to complete.

        Returns True if idle (all jobs finished), False if timed out.
        """
        if self._offline_scheduler is None:
            return True
        return self._offline_scheduler.wait_for_all(timeout=timeout)

    def wait_for_refinements(self, timeout: Optional[float] = 30.0) -> bool:
        """
        Explicitly wait for all pending and running Track 3 refinement jobs to complete.

        Returns True if idle (all jobs finished), False if timed out.
        """
        if self._refinement_scheduler is None:
            return True
        return self._refinement_scheduler.wait_for_all(timeout=timeout)

    def resync(self, first_sample_index: int) -> List[TranscriptEvent]:
        """Flush before acknowledging a gap; pending workers can complete callbacks."""
        with self._lifecycle_lock:
            if self._is_closed:
                raise RuntimeError("Coordinator is closed")
            flushed_events = self.flush()
            with self._lock, self._streaming_lock:
                self._handoff_buffer.resync(first_sample_index)
                self._active_utterance_id += 1
                next_id = self._active_utterance_id
                self._current_stream_session.reset(
                    sample_rate=self._sample_rate, start_sample=first_sample_index,
                )
                self._utterances[next_id] = UtteranceRecord(
                    utterance_id=next_id, segment_id=next_id, session_id=self._session_id,
                    state=UtteranceState.CREATED,
                    streaming_session_id=f"{self._session_id}_stream_utt_{next_id}",
                )
                self._next_expected_sample = first_sample_index
            return flushed_events

    def reset(self) -> None:
        """Drain old workers before reusing utterance IDs for a new meeting stream."""
        with self._lifecycle_lock:
            if self._is_closed:
                raise RuntimeError("Coordinator is closed")
            self.flush()
            # Never join workers with _lock held: their final callbacks acquire it.
            if self._refinement_scheduler is not None:
                self._refinement_scheduler.shutdown(wait=True, cancel_queued=True)
            if self._offline_scheduler is not None:
                self._offline_scheduler.shutdown(wait=True, cancel_queued=True)
            with self._lock, self._streaming_lock:
                self._handoff_buffer.reset()
                self._utterances.clear()
                self._events.clear()
                self._active_utterance_id = 0
                self._next_expected_sample = 0
                self._source_samples_processed = 0
                self._current_stream_session.reset(sample_rate=self._sample_rate, start_sample=0)
                self._utterances[0] = UtteranceRecord(
                    utterance_id=0, segment_id=0, session_id=self._session_id,
                    state=UtteranceState.CREATED,
                    streaming_session_id=f"{self._session_id}_stream_utt_0",
                )
                if self._refinement_service is not None:
                    self._refinement_scheduler = AsyncRefinementScheduler(
                        self._refinement_service,
                        max_workers=self._refinement_max_workers,
                        max_queue_size=self._refinement_max_queue_size,
                        on_state_change=self._on_refinement_state_change,
                    )
                if self._async_offline:
                    self._offline_scheduler = AsyncOfflineScheduler(
                        self._offline_service,
                        max_workers=self._max_offline_workers,
                        max_queue_size=self._max_offline_queue_size,
                        on_state_change=self._on_offline_state_change,
                    )

    def close(self) -> None:
        """Flush the tail and close workers; factory-created backends are owned here."""
        with self._lifecycle_lock:
            if self._is_closed:
                return
            try:
                self.flush()
            finally:
                with self._lock:
                    self._is_closed = True
                    schedulers = (self._refinement_scheduler, self._offline_scheduler)
                    self._refinement_scheduler = self._offline_scheduler = None
                for scheduler in schedulers:
                    if scheduler is not None:
                        scheduler.shutdown(wait=True, cancel_queued=True)
                with self._streaming_lock:
                    self._current_stream_session.close()
                if self._close_backends:
                    backends = [self._streaming_backend, self._offline_service.backend]
                    if self._refinement_service is not None:
                        backends.append(self._refinement_service.backend)
                    closed = set()
                    for backend in backends:
                        close = getattr(backend, "close", None)
                        if close is not None and id(backend) not in closed:
                            close()
                            closed.add(id(backend))

    def __enter__(self) -> DualTrackASRCoordinator:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()

    # ------------------------------------------------------------------ query API
    def get_utterance(self, utterance_id: int) -> Optional[UtteranceRecord]:
        with self._lock:
            return self._utterances.get(utterance_id)

    def get_all_utterances(self) -> List[UtteranceRecord]:
        """Return all utterances in deterministic numerical utterance_id order."""
        with self._lock:
            return [self._utterances[k] for k in sorted(self._utterances.keys())]

    def release_completed_audio(self, utterance_id: int) -> None:
        """Release decoded waveform storage after synchronous S02-only file processing."""
        with self._lock:
            if self._async_offline or self._refinement_service is not None:
                raise RuntimeError("Audio may still be needed by asynchronous/refinement workers")
            record = self._utterances[utterance_id]
            if record.offline_state != OfflineState.COMPLETED:
                raise RuntimeError("Cannot release audio before S02 completes")
            record.segment_audio = None
            record.offline_request = None
            record.streaming_partials.clear()

    def get_events(self) -> List[TranscriptEvent]:
        with self._lock:
            return list(self._events)

    # ------------------------------------------------------------------ refinement promotion API
    def promote_refinement(
        self,
        utterance_id: int,
        expected_revision_id: str,
        approval_reason: str,
        *,
        candidate_id: Optional[str] = None,
    ) -> PromotionResult:
        """
        Explicitly promote an approved S06B refinement candidate to become effective_text.

        Authoritative Requirements (Phase 7C.4.3):
            1. S06B candidate must be COMPLETED and non-empty.
            2. Utterance must possess a valid, non-empty S02 baseline transcript.
            3. expected_revision_id must match current effective_revision_id
               (optimistic concurrency check).
            4. If candidate_id is provided, it must match candidate identity.
            5. Repeated identical calls are idempotent (no duplicate revisions or events).
            6. Atomically appends a new TranscriptRevision and emits TRANSCRIPT_PROMOTED event.
            7. Previous S01 and S02 revisions remain completely intact.
        """
        if not isinstance(approval_reason, str) or not approval_reason.strip():
            raise ValueError("approval_reason must be a non-empty string")
        if not isinstance(expected_revision_id, str) or not expected_revision_id.strip():
            raise ValueError("expected_revision_id must be a non-empty string")

        with self._lock:
            utt = self._utterances.get(utterance_id)
            if utt is None:
                raise UtteranceNotFoundError(f"Utterance ID {utterance_id} does not exist")

            # 1. Idempotency check: if already promoted to this S06B candidate
            if (
                utt.promoted_revision is not None
                and (
                    utt.promoted_revision.parent_revision_id == expected_revision_id
                    or utt.promoted_revision.revision_id == expected_revision_id
                )
                and utt.promoted_revision.source_track == "S06B"
            ):
                return PromotionResult(
                    success=True,
                    utterance_id=utterance_id,
                    promoted_revision_id=utt.promoted_revision.revision_id,
                    effective_text=utt.effective_text,
                    previous_revision_id=utt.promoted_revision.parent_revision_id or expected_revision_id,
                    approval_reason=utt.promoted_revision.approval_reason or approval_reason,
                    is_idempotent_repeat=True,
                )

            # 2. Candidate ID check if specified
            if candidate_id is not None:
                expected_cand_id = f"utt-{utterance_id}-s06b"
                if candidate_id not in (expected_cand_id, "s06b", str(utt.segment_id)):
                    raise InvalidCandidateError(
                        f"Candidate ID {candidate_id!r} does not match active candidate identity"
                    )

            # 3. Check refinement candidate state and validity
            if utt.refinement_state != RefinementState.COMPLETED:
                raise InvalidCandidateError(
                    f"Cannot promote refinement in state {utt.refinement_state.value}; must be COMPLETED"
                )

            ref_text = utt.refinement_text
            if not ref_text or not ref_text.strip():
                raise InvalidCandidateError("Cannot promote empty refinement candidate")

            # 4. Check S02 baseline transcript validity
            s02_text = (
                utt.offline_projected_result.text
                if utt.offline_projected_result is not None
                else (utt.offline_raw_result.text if utt.offline_raw_result is not None else "")
            )
            if not s02_text or not s02_text.strip():
                raise MissingBaselineError(
                    "Cannot promote refinement: utterance lacks a valid non-empty S02 baseline transcript"
                )

            # 5. Optimistic concurrency check
            current_effective = utt.effective_revision_id
            if expected_revision_id != current_effective:
                raise StaleRevisionError(
                    f"Expected revision ID {expected_revision_id!r} does not match current "
                    f"effective revision ID {current_effective!r}"
                )

            # 6. Atomic creation and append of new revision
            timestamp_s = (
                utt.refinement_projected_result.crop_start_time_s
                if utt.refinement_projected_result is not None
                else (utt.segment_audio.crop_start_time_s if utt.segment_audio else 0.0)
            )
            rev_seq = len(utt.revisions) + 1
            new_rev_id = f"utt-{utterance_id}-rev-{rev_seq}"
            promoted_rev = TranscriptRevision(
                revision_id=new_rev_id,
                utterance_id=utterance_id,
                source_track="S06B",
                raw_text=ref_text,
                normalized_text=normalize_for_comparison(ref_text),
                created_at_s=timestamp_s,
                sequence_number=rev_seq,
                parent_revision_id=expected_revision_id,
                promotion_status="promoted",
                is_promoted=True,
                approval_reason=approval_reason,
                projected_result=utt.refinement_projected_result,
                raw_result=utt.refinement_raw_result,
            )

            utt.revisions.append(promoted_rev)
            utt.effective_revision_id = new_rev_id
            utt.promoted_revision = promoted_rev

            # 7. Emit observable TRANSCRIPT_PROMOTED event
            promote_evt = TranscriptEvent(
                event_type=TranscriptEventType.TRANSCRIPT_PROMOTED,
                utterance_id=utterance_id,
                segment_id=utt.segment_id,
                text=promoted_rev.raw_text,
                is_final=True,
                track="refinement",
                timestamp_s=timestamp_s,
                revision=rev_seq,
                projected_result=utt.refinement_projected_result,
                refinement_state=utt.refinement_state,
                revision_id=new_rev_id,
                approval_reason=approval_reason,
                previous_revision_id=expected_revision_id,
                reconciliation_decision=utt.reconciliation_evaluation.decision if utt.reconciliation_evaluation else None,
            )
            self._record_and_dispatch_event(promote_evt)

            return PromotionResult(
                success=True,
                utterance_id=utterance_id,
                promoted_revision_id=new_rev_id,
                effective_text=promoted_rev.raw_text,
                previous_revision_id=expected_revision_id,
                approval_reason=approval_reason,
                is_idempotent_repeat=False,
            )

    def get_utterance_revisions(self, utterance_id: int) -> List[TranscriptRevision]:
        """Return an immutable copy of the append-only revision history for an utterance."""
        with self._lock:
            utt = self._utterances.get(utterance_id)
            if utt is None:
                raise UtteranceNotFoundError(f"Utterance ID {utterance_id} does not exist")
            return list(utt.revisions)

    def get_effective_revision(self, utterance_id: int) -> Optional[TranscriptRevision]:
        """Return the currently effective TranscriptRevision for an utterance."""
        with self._lock:
            utt = self._utterances.get(utterance_id)
            if utt is None:
                raise UtteranceNotFoundError(f"Utterance ID {utterance_id} does not exist")
            return utt.effective_revision

    def set_event_listener(self, listener: Optional[Callable[[TranscriptEvent], None]]) -> None:
        """Set or update the event listener callback."""
        with self._lock:
            self._event_listener = listener
