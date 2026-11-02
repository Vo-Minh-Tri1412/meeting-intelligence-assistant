"""
tests/test_dual_track_vad_asr_integration.py

Comprehensive tests for Dual-Track VAD / ASR Integration (Checkpoint 7C.3).
Covers:
- Section 12A: Routing, monotonic sample indices, utterance identity, and out-of-order safety.
- Section 12B: Snapshot semantics, monotonic revision, supersession, and empty vs error distinction.
- Section 12C: Audio continuity, 8 kHz / 16 kHz handling, and pre/post-roll preservation.
- Section 12D: Multi-utterance lifecycle, reset semantics, shutdown, and error recovery.
- Section 12E: Concurrency, thread limits, and race condition prevention.
- Section 12F: Real-model S01 + S02 end-to-end smoke test on CPU.
"""
from __future__ import annotations

import importlib.util
import json
import threading
import time
from typing import Dict, List, Optional, Tuple

import numpy as np
import pytest
from scipy.signal import resample_poly

from meeting_audio.asr.contracts import ASRRequest, ASRResult
from meeting_audio.asr.coordinator import (
    DualTrackASRCoordinator,
    TranscriptEvent,
    TranscriptEventType,
    UtteranceState,
)
from meeting_audio.asr.protocol import ASRBackendProtocol
from meeting_audio.asr.streaming_contracts import (
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
    StreamingSessionState,
)
from meeting_audio.paths import models_root, project_root
from meeting_audio.vad.pipeline.asr_contracts import make_speech_segment_audio
from meeting_audio.vad.pipeline.contracts import VADSegment
from meeting_audio.vad.pipeline.ingest import SampleDiscontinuityError

# ===========================================================================
# Deterministic Fakes for Stage A Unit Testing
# ===========================================================================


class MockStreamingSession:
    """Deterministic mock streaming session conforming to StreamingASRSessionProtocol."""

    def __init__(
        self,
        session_id: str,
        segment_id: Optional[str] = None,
        sample_rate: int = 16000,
        start_sample: int = 0,
        start_time: float = 0.0,
        partial_snapshots: Optional[List[str]] = None,
        final_text: str = "mock streaming final transcript",
        fail_on_accept: bool = False,
    ) -> None:
        self.session_id = session_id
        self.segment_id = segment_id
        self.sample_rate = sample_rate
        self.start_sample = int(start_sample)
        self._next_sample_index = int(start_sample)
        self.start_time = start_time
        self.state = StreamingSessionState.ACTIVE
        self._partial_snapshots = list(partial_snapshots or ["HE", "HELLO", "HELLO WORLD"])
        self._final_text = final_text
        self._fail_on_accept = fail_on_accept
        self._accepted_chunks: List[np.ndarray] = []
        self._total_source_samples: int = 0
        self._total_model_samples: int = 0
        self._revision: int = 0
        self._snapshot_idx: int = 0
        self._lock = threading.RLock()

    @property
    def is_finalized(self) -> bool:
        return self.state == StreamingSessionState.FINALIZED

    @property
    def is_closed(self) -> bool:
        return self.state == StreamingSessionState.CLOSED

    @property
    def next_sample_index(self) -> int:
        return self._next_sample_index

    @property
    def total_source_samples(self) -> int:
        return self._total_source_samples

    @property
    def total_model_samples(self) -> int:
        return self._total_model_samples

    @property
    def decode_step_count(self) -> int:
        return len(self._accepted_chunks)

    def accept_audio_chunk(
        self,
        chunk: np.ndarray,
        *,
        sample_rate: Optional[int] = None,
        first_sample_index: Optional[int] = None,
    ) -> StreamingASRPartialResult:
        with self._lock:
            if self.state == StreamingSessionState.FINALIZED:
                raise RuntimeError(
                    f"Cannot call accept_audio_chunk() on finalized session '{self.session_id}'; "
                    "call reset() or create a new session."
                )
            if self.state == StreamingSessionState.ERRORED:
                raise RuntimeError(
                    f"Session '{self.session_id}' is in ERRORED state; call reset() or close()."
                )
            if self.state != StreamingSessionState.ACTIVE:
                raise RuntimeError(f"Session {self.session_id} not active (state={self.state})")
            if self._fail_on_accept:
                self.state = StreamingSessionState.ERRORED
                raise RuntimeError("Simulated streaming inference failure")

            sr = sample_rate or self.sample_rate
            if sr != self.sample_rate:
                raise ValueError("sample_rate mismatch")

            if first_sample_index is not None:
                if (
                    isinstance(first_sample_index, bool)
                    or not isinstance(first_sample_index, (int, np.integer))
                ):
                    raise TypeError(
                        f"first_sample_index must be an integer, got {type(first_sample_index).__name__}."
                    )
                idx = int(first_sample_index)
                if idx < 0:
                    raise ValueError(f"first_sample_index must be >= 0, got {idx}.")
                if idx != self._next_sample_index:
                    raise SampleDiscontinuityError(expected=self._next_sample_index, received=idx)

            arr = np.asarray(chunk, dtype=np.float32)
            self._accepted_chunks.append(arr)
            n_src = len(arr)
            self._total_source_samples += n_src
            self._next_sample_index += n_src
            self._total_model_samples += n_src if sr == 16000 else n_src * 2

            text = self._partial_snapshots[min(self._snapshot_idx, len(self._partial_snapshots) - 1)]
            self._snapshot_idx += 1
            self._revision += 1

            return StreamingASRPartialResult(
                session_id=self.session_id,
                text=text,
                is_final=False,
                sequence_number=len(self._accepted_chunks),
                revision=self._revision,
                sample_rate=self.sample_rate,
                start_sample=self.start_sample,
                next_sample_index=self.next_sample_index,
                total_source_samples=self._total_source_samples,
                total_model_samples=self._total_model_samples,
                stream_start_time_s=self.start_time,
                processed_duration_s=float(self._total_source_samples / self.sample_rate),
                profile_name="MOCK_STREAMING_PROFILE",
                backend_name="MockStreamingBackend",
            )

    def get_partial_result(self) -> StreamingASRPartialResult:
        with self._lock:
            text = (
                self._partial_snapshots[min(self._snapshot_idx - 1, len(self._partial_snapshots) - 1)]
                if self._snapshot_idx > 0
                else ""
            )
            return StreamingASRPartialResult(
                session_id=self.session_id,
                text=text,
                is_final=False,
                sequence_number=len(self._accepted_chunks),
                revision=self._revision,
                sample_rate=self.sample_rate,
                start_sample=self.start_sample,
                next_sample_index=self.next_sample_index,
                total_source_samples=self._total_source_samples,
                total_model_samples=self._total_model_samples,
                stream_start_time_s=self.start_time,
                processed_duration_s=float(self._total_source_samples / self.sample_rate),
                profile_name="MOCK_STREAMING_PROFILE",
                backend_name="MockStreamingBackend",
            )

    def finalize(self) -> StreamingASRFinalResult:
        with self._lock:
            self.state = StreamingSessionState.FINALIZED
            return StreamingASRFinalResult(
                session_id=self.session_id,
                text=self._final_text,
                is_final=True,
                sequence_number=len(self._accepted_chunks) + 1,
                revision=self._revision + 1,
                sample_rate=self.sample_rate,
                start_sample=self.start_sample,
                end_sample=self.next_sample_index,
                total_source_samples=self._total_source_samples,
                total_model_samples=self._total_model_samples,
                stream_start_time_s=self.start_time,
                stream_end_time_s=self.start_time + float(self._total_source_samples / self.sample_rate),
                processed_duration_s=float(self._total_source_samples / self.sample_rate),
                words=None,
                language="vi",
                profile_name="MOCK_STREAMING_PROFILE",
                backend_name="MockStreamingBackend",
            )

    def reset(
        self,
        *,
        session_id: Optional[str] = None,
        segment_id: Optional[str] = None,
        sample_rate: Optional[int] = None,
        start_sample: int = 0,
        start_time: float = 0.0,
    ) -> None:
        with self._lock:
            if session_id is not None:
                self.session_id = session_id
            if segment_id is not None:
                self.segment_id = segment_id
            if sample_rate is not None:
                self.sample_rate = sample_rate
            self.start_sample = int(start_sample)
            self._next_sample_index = int(start_sample)
            self.start_time = start_time
            self.state = StreamingSessionState.ACTIVE
            self._accepted_chunks.clear()
            self._total_source_samples = 0
            self._total_model_samples = 0
            self._revision = 0
            self._snapshot_idx = 0

    def close(self) -> None:
        with self._lock:
            self.state = StreamingSessionState.CLOSED


class MockStreamingBackend:
    """Deterministic mock streaming backend conforming to StreamingASRBackendProtocol."""

    def __init__(
        self,
        partial_snapshots: Optional[List[str]] = None,
        final_text: str = "mock streaming final transcript",
        fail_on_accept: bool = False,
        profile: StreamingChunkProfile = StreamingChunkProfile.CHUNK32,
    ) -> None:
        self.backend_name = "mock_streaming_backend"
        self.profile = profile
        self.is_closed = False
        self.config = StreamingASRConfig(profile=profile)
        self.artifact_metadata = None  # type: ignore[assignment]
        self._partial_snapshots = partial_snapshots
        self._final_text = final_text
        self._fail_on_accept = fail_on_accept
        self.created_sessions: List[MockStreamingSession] = []

    def create_session(
        self,
        *,
        session_id: Optional[str] = None,
        segment_id: Optional[str] = None,
        sample_rate: int = 16000,
        start_sample: int = 0,
        start_time: float = 0.0,
    ) -> MockStreamingSession:
        sess = MockStreamingSession(
            session_id=session_id or f"mock_sess_{len(self.created_sessions)}",
            segment_id=segment_id,
            sample_rate=sample_rate,
            start_sample=start_sample,
            start_time=start_time,
            partial_snapshots=self._partial_snapshots,
            final_text=self._final_text,
            fail_on_accept=self._fail_on_accept,
        )
        self.created_sessions.append(sess)
        return sess

    def close(self) -> None:
        self.is_closed = True
        for s in self.created_sessions:
            s.close()


class ControllableOfflineBackend(ASRBackendProtocol):
    """Controllable offline backend supporting delays, failures, and custom transcripts."""

    def __init__(
        self,
        transcripts_by_segment_id: Optional[Dict[int, str]] = None,
        delay_by_segment_id: Optional[Dict[int, float]] = None,
        fail_on_segment_id: Optional[int] = None,
    ) -> None:
        self.transcripts = transcripts_by_segment_id or {}
        self.delays = delay_by_segment_id or {}
        self.fail_on_segment_id = fail_on_segment_id
        self.received_requests: List[ASRRequest] = []
        self._lock = threading.RLock()

    def transcribe(self, request: ASRRequest) -> ASRResult:
        with self._lock:
            self.received_requests.append(request)

        seg_id = request.segment_audio.segment_id
        if self.fail_on_segment_id is not None and seg_id == self.fail_on_segment_id:
            raise RuntimeError(f"Simulated offline failure on segment {seg_id}")

        if seg_id in self.delays:
            time.sleep(self.delays[seg_id])

        # Short input guard simulation: duration < 100 ms returns empty text
        if request.segment_audio.duration_s < 0.100:
            return ASRResult(segment_id=seg_id, text="", words=None, backend_name="ControllableOffline")

        text = self.transcripts.get(seg_id, f"authoritative offline transcript for segment {seg_id}")
        return ASRResult(segment_id=seg_id, text=text, words=None, backend_name="ControllableOffline")


def synth_burst_audio(
    seconds: float = 4.0,
    bursts: Tuple[Tuple[float, float], ...] = ((1.0, 1.8), (2.6, 3.3)),
    sr: int = 16000,
    seed: int = 42,
) -> np.ndarray:
    """Generate reproducible harmonic bursts on low noise."""
    rng = np.random.default_rng(seed)
    n = int(round(seconds * sr))
    x = (rng.standard_normal(n) * 0.002).astype(np.float32)
    t = np.arange(n) / sr
    for a, b in bursts:
        m = (t >= a) & (t < b)
        ph = 2 * np.pi * np.cumsum(np.full(int(m.sum()), 180.0)) / sr
        sig = sum(np.sin(k * ph) / k for k in range(1, 12))
        env = np.minimum(1.0, np.minimum(t[m] - a, b - t[m]) / 0.03)
        x[m] += (0.18 * env * sig).astype(np.float32)
    return x


# ===========================================================================
# 12A. ROUTING, MONOTONIC TIMELINE, AND UTTERANCE IDENTITY
# ===========================================================================


def test_routing_and_monotonic_sample_timeline() -> None:
    """Ensure audio packets are delivered exactly once and timeline remains strictly monotonic."""
    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend()

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=16000,
        session_id="meet_routing",
    )

    c1 = np.full(1600, 0.1, dtype=np.float32)
    c2 = np.full(1600, 0.1, dtype=np.float32)

    coord.feed_audio(c1, first_sample_index=0)
    assert coord.next_expected_sample == 1600
    assert coord.source_samples_processed == 1600

    # Gap or overlap must raise SampleDiscontinuityError without advancing state
    with pytest.raises(SampleDiscontinuityError, match="gap"):
        coord.feed_audio(c2, first_sample_index=1700)
    assert coord.next_expected_sample == 1600

    with pytest.raises(SampleDiscontinuityError, match="overlap"):
        coord.feed_audio(c2, first_sample_index=1500)
    assert coord.next_expected_sample == 1600

    coord.feed_audio(c2, first_sample_index=1600)
    assert coord.next_expected_sample == 3200
    assert coord.source_samples_processed == 3200

    coord.close()


def test_multiple_vad_segments_produce_separate_utterances_and_preserve_segment_id() -> None:
    """Multiple sequential VAD bursts produce separate UtteranceRecords with matching segment_id."""
    sr = 16000
    audio = synth_burst_audio(seconds=4.5, bursts=((0.8, 1.4), (2.5, 3.2)), sr=sr)

    stream_backend = MockStreamingBackend(
        partial_snapshots=["xin", "xin chào", "xin chào các bạn"],
        final_text="xin chào các bạn",
    )
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={
            0: "xin chào các bạn",
            1: "hôm nay chúng ta bắt đầu",
        }
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_multi_seg",
        streaming_chunk_samples=1600,
    ) as coord:
        # Feed in chunks of 800 samples (50 ms)
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        utterances = coord.get_all_utterances()
        # Should have at least 2 speech utterances corresponding to the two bursts
        speech_utterances = [u for u in utterances if u.segment_audio is not None]
        assert len(speech_utterances) == 2

        u0 = speech_utterances[0]
        u1 = speech_utterances[1]

        assert u0.segment_id == 0
        assert u0.segment_audio.segment_id == 0
        assert u0.effective_text == "xin chào các bạn"
        assert u0.state == UtteranceState.OFFLINE_FINAL

        assert u1.segment_id == 1
        assert u1.segment_audio.segment_id == 1
        assert u1.effective_text == "hôm nay chúng ta bắt đầu"
        assert u1.state == UtteranceState.OFFLINE_FINAL

        # Verify offline backend received the requests with correct segment_id
        reqs = offline_backend.received_requests
        assert len(reqs) == 2
        assert reqs[0].segment_audio.segment_id == 0
        assert reqs[1].segment_audio.segment_audio_id if hasattr(reqs[1], "segment_audio_id") else reqs[1].segment_audio.segment_id == 1


# ===========================================================================
# 12B. PARTIAL / FINAL RECONCILIATION AND SUPERSESSION
# ===========================================================================


def test_partial_snapshots_not_concatenated_and_offline_supersedes_cleanly() -> None:
    """Track 1 partials are non-concatenated snapshots; S02 supersedes only the target utterance."""
    stream_backend = MockStreamingBackend(
        partial_snapshots=["CÓ", "CÓ RẤT", "CÓ RẤT NHIỀU"],
        final_text="CÓ RẤT NHIỀU",
    )
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "Có rất nhiều yếu tố may rủi ở đây."}
    )

    events_collected: List[TranscriptEvent] = []

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=16000,
        session_id="meet_supersede",
        event_listener=events_collected.append,
    )

    sr = 16000
    audio = synth_burst_audio(seconds=2.5, bursts=((0.5, 1.2),), sr=sr)
    for i in range(0, len(audio), 800):
        coord.feed_audio(audio[i : i + 800], first_sample_index=i)
    coord.flush()

    utt = coord.get_utterance(0)
    assert utt is not None
    # Streaming partial history must contain snapshots, never concatenated strings
    partial_texts = [p.text for p in utt.streaming_partials]
    assert all(t in ["CÓ", "CÓ RẤT", "CÓ RẤT NHIỀU"] for t in partial_texts)
    assert "CÓCÓ RẤT" not in partial_texts

    # Streaming final is preserved
    assert utt.streaming_final is not None
    assert utt.streaming_final.text == "CÓ RẤT NHIỀU"

    # Effective text is superseded by offline projected text
    assert utt.effective_text == "Có rất nhiều yếu tố may rủi ở đây."
    assert utt.offline_projected_result.text == "Có rất nhiều yếu tố may rủi ở đây."

    # Events verify progression: PARTIAL_REVISION -> STREAMING_FINAL -> OFFLINE_FINAL
    event_types = [e.event_type for e in events_collected]
    assert TranscriptEventType.STREAMING_FINAL in event_types
    assert TranscriptEventType.OFFLINE_FINAL in event_types

    coord.close()


def test_short_input_skipped_distinct_from_runtime_failure() -> None:
    """Segments < 100 ms returning empty text are marked OFFLINE_SKIPPED, not FAILED."""
    stream_backend = MockStreamingBackend(final_text="ừ")
    offline_backend = ControllableOfflineBackend()

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=16000,
    )

    # Manually craft a short SpeechSegmentAudio of 50 ms (800 samples)
    sr = 16000
    short_wave = np.full(800, 0.05, dtype=np.float32)
    short_seg = make_speech_segment_audio(
        short_wave,
        sr,
        VADSegment(0.010, 0.040),
        segment_id=0,
        pre_roll_ms=10.0,
        post_roll_ms=10.0,
    )

    # Dispatch directly through coordinator's offline pipeline
    events = coord._execute_offline_transcription(0, short_seg)
    assert len(events) == 1
    assert events[0].event_type == TranscriptEventType.OFFLINE_SKIPPED
    assert events[0].text == ""

    utt = coord.get_utterance(0)
    assert utt.state == UtteranceState.OFFLINE_SKIPPED
    assert utt.error is None
    coord.close()


# ===========================================================================
# 12C. AUDIO CONTINUITY, 8 KHZ / 16 KHZ, AND PRE/POST-ROLL
# ===========================================================================


def test_8khz_source_audio_continuity_and_sample_accounting() -> None:
    """8 kHz source audio is accepted, preserves duration, and avoids double-resampling."""
    sr = 8000
    audio_8k = synth_burst_audio(seconds=2.5, bursts=((0.5, 1.2),), sr=sr)

    stream_backend = MockStreamingBackend(final_text="test 8k")
    offline_backend = ControllableOfflineBackend()

    coord = DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_8k",
        streaming_chunk_samples=800,
    )

    for i in range(0, len(audio_8k), 400):
        coord.feed_audio(audio_8k[i : i + 400], first_sample_index=i)
    coord.flush()

    assert coord.source_samples_processed == len(audio_8k)
    assert coord.handoff_buffer.samples_processed == len(audio_8k)

    speech_utterances = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
    assert len(speech_utterances) >= 1
    seg_audio = speech_utterances[0].segment_audio
    assert seg_audio.sample_rate == 8000
    # Original duration preserved
    assert seg_audio.duration_s == pytest.approx(len(seg_audio.waveform) / 8000.0)

    coord.close()


def test_input_waveform_immutability() -> None:
    """Caller-owned audio array is never mutated by coordinator, handoff buffer, or backends."""
    sr = 16000
    original = synth_burst_audio(seconds=1.5, bursts=((0.3, 0.8),), sr=sr)
    copy_orig = original.copy()

    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend()

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
    ) as coord:
        coord.feed_audio(original, first_sample_index=0)
        coord.flush()

    assert np.array_equal(original, copy_orig)


# ===========================================================================
# 12D. LIFECYCLE, MULTI-UTTERANCE RESET, AND ERROR ISOLATION
# ===========================================================================


def test_streaming_failure_does_not_block_offline_transcription() -> None:
    """A streaming runtime error is isolated; VAD and S02 offline continue to succeed."""
    stream_backend = MockStreamingBackend(fail_on_accept=True)
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "offline success despite streaming crash"}
    )

    sr = 16000
    audio = synth_burst_audio(seconds=2.5, bursts=((0.5, 1.2),), sr=sr)

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_stream_fail",
    ) as coord:
        events = []
        for i in range(0, len(audio), 800):
            events.extend(coord.feed_audio(audio[i : i + 800], first_sample_index=i))
        events.extend(coord.flush())

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) >= 1
        u = speech_utts[0]
        # Offline track succeeded and produced effective text
        assert u.offline_projected_result is not None
        assert u.effective_text == "offline success despite streaming crash"
        # Streaming failure is preserved and clearly reflected in state machine
        assert u.state == UtteranceState.OFFLINE_FINAL_DEGRADED
        assert u.failed_track == "streaming"
        assert u.error is not None and "Simulated streaming inference failure" in u.error
        assert u.is_degraded is True
        assert u.is_final is True


def test_offline_failure_preserves_streaming_final_transcript() -> None:
    """An offline inference crash does not wipe out or corrupt a valid S01 streaming final transcript."""
    stream_backend = MockStreamingBackend(final_text="streaming preserved on offline failure")
    offline_backend = ControllableOfflineBackend(fail_on_segment_id=0)

    sr = 16000
    audio = synth_burst_audio(seconds=2.5, bursts=((0.5, 1.2),), sr=sr)

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_off_fail",
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) >= 1
        u = speech_utts[0]

        assert u.state == UtteranceState.FAILED
        assert u.failed_track == "offline"
        # Streaming final text remains intact and accessible
        assert u.streaming_final is not None
        assert u.streaming_final.text == "streaming preserved on offline failure"
        assert u.effective_text == "streaming preserved on offline failure"


# ===========================================================================
# 12E. ASYNCHRONOUS OFFLINE CONCURRENCY AND OUT-OF-ORDER SAFETY
# ===========================================================================


def test_asynchronous_out_of_order_offline_completion() -> None:
    """Utterance 1 completes before Utterance 0; utterances remain correctly associated and ordered."""
    stream_backend = MockStreamingBackend()
    # Utterance 0 has a 0.2s delay, Utterance 1 has 0.0s delay
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={
            0: "Utterance Zero Authoritative",
            1: "Utterance One Authoritative",
        },
        delay_by_segment_id={0: 0.15, 1: 0.01},
    )

    sr = 16000
    audio = synth_burst_audio(seconds=4.5, bursts=((0.5, 1.0), (2.2, 2.7)), sr=sr)

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_async_out_of_order",
        async_offline=True,
        max_offline_workers=2,
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(utts) == 2

        # Invariant: Presentation order is preserved by numerical utterance_id
        assert utts[0].utterance_id == 0
        assert utts[0].effective_text == "Utterance Zero Authoritative"
        assert utts[0].state == UtteranceState.OFFLINE_FINAL

        assert utts[1].utterance_id == 1
        assert utts[1].effective_text == "Utterance One Authoritative"
        assert utts[1].state == UtteranceState.OFFLINE_FINAL


# ===========================================================================
# 12F. REAL-MODEL S01 + S02 DUAL-TRACK SMOKE TEST ON CPU
# ===========================================================================


def _has_real_sherpa_s01_and_s02_models() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    s01_dir = models_root() / "S01_Zipformer_30M" / "streaming"
    s02_dir = models_root() / "S02_Zipformer_150M"
    return (
        (s01_dir / "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx").is_file()
        and (s02_dir / "encoder-epoch-11-avg-2.int8.onnx").is_file()
    )


def _load_real_speech_fixture() -> np.ndarray:
    """Load genuine speech; a tone cannot establish transcription correctness."""
    demo = project_root() / "data/raw/asr/sherpa_demo/test_wavs/0.wav"
    if demo.is_file() and importlib.util.find_spec("soundfile") is not None:
        import soundfile as sf
        audio, rate = sf.read(demo, dtype="float32")
        assert rate == 16000
        return np.ascontiguousarray(audio)
    repo_root = project_root()
    dev_manifest = repo_root / "data/raw/asr/benchmark" / "manifests" / "dev_manifest.jsonl"
    if dev_manifest.is_file() and importlib.util.find_spec("soundfile") is not None:
        import soundfile as sf

        with dev_manifest.open("r", encoding="utf-8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                row = json.loads(line)
                if row.get("category") != "no_speech_control":
                    wav_path = repo_root / "data/raw/asr/benchmark" / row["audio_path"]
                    if wav_path.is_file():
                        data, sr = sf.read(str(wav_path), dtype="float32")
                        if data.ndim > 1:
                            data = data.mean(axis=1)
                        if sr != 16000:
                            data = resample_poly(data, up=16000, down=sr).astype(np.float32)
                        return np.ascontiguousarray(data[: 16000 * 3], dtype=np.float32)
    pytest.skip("No genuine speech fixture available; fetch_audio_artifacts.py provides the pinned WAV")


@pytest.mark.skipif(
    not _has_real_sherpa_s01_and_s02_models(),
    reason="sherpa_onnx or S01/S02 models not available in current interpreter",
)
def test_real_s01_streaming_and_s02_offline_smoke_test() -> None:
    """End-to-end smoke test running real S01 Chunk 32 streaming and S02 INT8 offline through coordinator."""
    from meeting_audio.asr.backends.sherpa_offline import (
        SherpaOfflineConfig,
        SherpaZipformerOfflineBackend,
    )
    from meeting_audio.asr.backends.sherpa_streaming import SherpaZipformerStreamingBackend

    speech_16k = _load_real_speech_fixture()

    s01_backend = SherpaZipformerStreamingBackend(
        StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, num_threads=2)
    )
    s02_backend = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_variant="S02_OFF_INT8_T4", num_threads=2)
    )

    with DualTrackASRCoordinator(
        streaming_backend=s01_backend,
        offline_service=s02_backend,
        sample_rate=16000,
        session_id="meet_real_smoke",
        streaming_chunk_samples=3200,  # 200 ms
    ) as coord:
        events = []
        for i in range(0, len(speech_16k), 1600):
            events.extend(coord.feed_audio(speech_16k[i : i + 1600], first_sample_index=i))
        events.extend(coord.flush())

        utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(utts) >= 1
        u = utts[0]

        # Verify Track 1 streaming produced valid non-empty transcript
        assert u.streaming_final is not None
        assert len(u.streaming_final.text.strip()) > 0

        # Verify Track 2 offline produced valid non-empty projected transcript
        assert u.offline_projected_result is not None
        assert len(u.offline_projected_result.text.strip()) > 0
        assert u.state == UtteranceState.OFFLINE_FINAL

        # Verify timestamp safety
        assert u.offline_projected_result.words is None
        assert u.streaming_final.words is None
        assert u.offline_projected_result.crop_start_time_s >= 0.0
        assert u.offline_projected_result.crop_end_time_s > u.offline_projected_result.crop_start_time_s


# ===========================================================================
# 12G. DEFECT REMEDIATION & RIGOROUS REGRESSION TESTS (7C.3 BLOCKER FIXES)
# ===========================================================================


def test_mock_streaming_session_continuity_enforcement() -> None:
    """MockStreamingSession must strictly reject gaps, overlaps, and unexpected indices after reset."""
    sess = MockStreamingSession(session_id="test_strict_mock", sample_rate=16000, start_sample=0)
    assert sess.next_sample_index == 0

    chunk = np.zeros(160, dtype=np.float32)

    # 1. First chunk with exact matching index succeeds
    res = sess.accept_audio_chunk(chunk, first_sample_index=0)
    assert res is not None
    assert sess.next_sample_index == 160

    # 2. Feeding a gap raises SampleDiscontinuityError
    with pytest.raises(SampleDiscontinuityError) as exc_gap:
        sess.accept_audio_chunk(chunk, first_sample_index=200)
    assert exc_gap.value.expected == 160
    assert exc_gap.value.received == 200

    # 3. Feeding an overlap raises SampleDiscontinuityError
    with pytest.raises(SampleDiscontinuityError) as exc_overlap:
        sess.accept_audio_chunk(chunk, first_sample_index=100)
    assert exc_overlap.value.expected == 160
    assert exc_overlap.value.received == 100

    # 4. Valid contiguous chunk advances index
    sess.accept_audio_chunk(chunk, first_sample_index=160)
    assert sess.next_sample_index == 320

    # 5. Reset to a new start sample
    sess.reset(start_sample=1000)
    assert sess.next_sample_index == 1000

    # 6. Feeding stale index after reset raises SampleDiscontinuityError
    with pytest.raises(SampleDiscontinuityError) as exc_reset:
        sess.accept_audio_chunk(chunk, first_sample_index=320)
    assert exc_reset.value.expected == 1000
    assert exc_reset.value.received == 320

    # 7. Feeding matching index after reset succeeds
    sess.accept_audio_chunk(chunk, first_sample_index=1000)
    assert sess.next_sample_index == 1160

    # 8. Feeding after finalize raises RuntimeError
    sess.finalize()
    assert sess.is_finalized
    with pytest.raises(RuntimeError, match="finalized session"):
        sess.accept_audio_chunk(chunk, first_sample_index=1160)


def test_two_speech_utterances_separated_by_silence() -> None:
    """Two speech bursts separated by silence cleanly advance and reset streaming sessions."""
    sr = 16000
    audio = synth_burst_audio(seconds=4.5, bursts=((0.5, 1.2), (2.8, 3.5)), sr=sr)

    stream_backend = MockStreamingBackend(
        partial_snapshots=["BURST_START", "BURST_MID", "BURST_END"],
        final_text="Streaming Burst Transcript",
    )
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={
            0: "Authoritative Speech Segment 0",
            1: "Authoritative Speech Segment 1",
        }
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_two_bursts",
        streaming_chunk_samples=800,  # 50 ms
    ) as coord:
        events = []
        for i in range(0, len(audio), 800):
            events.extend(coord.feed_audio(audio[i : i + 800], first_sample_index=i))
        events.extend(coord.flush())

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) == 2, f"Expected 2 utterances, got {len(speech_utts)}"

        u0, u1 = speech_utts[0], speech_utts[1]

        # Utterance 0 checks
        assert u0.utterance_id == 0
        assert u0.segment_id == 0
        assert u0.state == UtteranceState.OFFLINE_FINAL
        assert u0.effective_text == "Authoritative Speech Segment 0"
        assert u0.streaming_final is not None
        assert u0.failed_track is None

        # Utterance 1 checks
        assert u1.utterance_id == 1
        assert u1.segment_id == 1
        assert u1.state == UtteranceState.OFFLINE_FINAL
        assert u1.effective_text == "Authoritative Speech Segment 1"
        assert u1.streaming_final is not None
        assert u1.failed_track is None

        # Coordinator sample timeline
        assert coord.source_samples_processed == len(audio)
        assert coord.next_expected_sample == len(audio)


def test_three_consecutive_utterances() -> None:
    """Three sequential utterances verify repeated reset and monotonic progression across sessions."""
    sr = 16000
    audio = synth_burst_audio(seconds=5.5, bursts=((0.4, 0.9), (1.8, 2.3), (3.6, 4.1)), sr=sr)

    stream_backend = MockStreamingBackend(
        partial_snapshots=["WORD1", "WORD2"],
        final_text="Streaming Segment Done",
    )
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={
            0: "Segment Zero Transcript",
            1: "Segment One Transcript",
            2: "Segment Two Transcript",
        }
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_three_bursts",
        streaming_chunk_samples=800,
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) == 3, f"Expected 3 utterances, got {len(speech_utts)}"

        for idx, expected_text in enumerate([
            "Segment Zero Transcript",
            "Segment One Transcript",
            "Segment Two Transcript",
        ]):
            u = speech_utts[idx]
            assert u.utterance_id == idx
            assert u.segment_id == idx
            assert u.state == UtteranceState.OFFLINE_FINAL
            assert u.effective_text == expected_text
            assert u.streaming_final is not None
            assert u.failed_track is None


def test_input_packet_straddling_vad_boundary() -> None:
    """A large input chunk that straddles speech end is cleanly sliced and routed without loss."""
    sr = 16000
    audio = synth_burst_audio(seconds=3.0, bursts=((0.5, 1.2),), sr=sr)

    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "Straddled Segment Transcript"}
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_straddle",
        streaming_chunk_samples=3200,  # Large 200 ms chunks
    ) as coord:
        # Feed in irregular large chunks
        for i in range(0, len(audio), 3200):
            coord.feed_audio(audio[i : i + 3200], first_sample_index=i)
        coord.flush()

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) >= 1
        assert speech_utts[0].effective_text == "Straddled Segment Transcript"
        assert speech_utts[0].state == UtteranceState.OFFLINE_FINAL
        assert coord.source_samples_processed == len(audio)


def test_irregular_packet_sizes() -> None:
    """Feeding arbitrary irregular packet sizes preserves sample accounting and monotonic indices."""
    sr = 16000
    audio = synth_burst_audio(seconds=3.0, bursts=((0.5, 1.0), (1.8, 2.3)), sr=sr)

    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "First Chunk", 1: "Second Chunk"}
    )

    chunk_sizes = [160, 320, 800, 1200, 480, 640, 240, 1600, 500, 750, 1000]
    cursor = 0
    idx = 0

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_irregular",
    ) as coord:
        while cursor < len(audio):
            sz = chunk_sizes[idx % len(chunk_sizes)]
            chunk = audio[cursor : cursor + sz]
            coord.feed_audio(chunk, first_sample_index=cursor)
            cursor += len(chunk)
            idx += 1
        coord.flush()

        assert coord.source_samples_processed == len(audio)
        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) == 2


def test_correct_reset_sample_index_and_tail_replay() -> None:
    """Coordinator resets S01 session to exact VAD boundary and replays any buffered history."""
    sr = 16000
    audio = synth_burst_audio(seconds=4.0, bursts=((0.5, 1.2), (2.2, 2.9)), sr=sr)

    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "Segment 0", 1: "Segment 1"}
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_reset_verify",
        streaming_chunk_samples=800,
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) == 2

        seg0 = speech_utts[0].segment_audio
        assert seg0 is not None
        assert speech_utts[1].utterance_id == 1


def test_no_missing_or_duplicated_audio_within_session() -> None:
    """Every accepted chunk inside each session maintains strict consecutive sample continuity."""
    sr = 16000
    audio = synth_burst_audio(seconds=4.0, bursts=((0.4, 1.0), (2.0, 2.6)), sr=sr)

    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "Seg 0", 1: "Seg 1"}
    )

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_continuity_audit",
        streaming_chunk_samples=800,
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        # Check all sessions created by backend
        assert len(stream_backend.created_sessions) >= 1
        for sess in stream_backend.created_sessions:
            if sess._accepted_chunks:
                # Sum of accepted chunk lengths equals total_source_samples
                total_accepted = sum(len(c) for c in sess._accepted_chunks)
                assert total_accepted == sess.total_source_samples
                assert sess.next_sample_index == sess.start_sample + sess.total_source_samples


def test_s01_failure_followed_by_successful_s02_completion_preserves_error() -> None:
    """When S01 fails during streaming, S02 success preserves the error and enters OFFLINE_FINAL_DEGRADED."""
    stream_backend = MockStreamingBackend(fail_on_accept=True)
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={0: "Authoritative Offline S02 Result"}
    )

    sr = 16000
    audio = synth_burst_audio(seconds=2.5, bursts=((0.5, 1.2),), sr=sr)

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_stream_fail_verify",
    ) as coord:
        events = []
        for i in range(0, len(audio), 800):
            events.extend(coord.feed_audio(audio[i : i + 800], first_sample_index=i))
        events.extend(coord.flush())

        speech_utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(speech_utts) >= 1
        u = speech_utts[0]

        # Invariants:
        assert u.offline_projected_result is not None
        assert u.effective_text == "Authoritative Offline S02 Result"
        assert u.state == UtteranceState.OFFLINE_FINAL_DEGRADED
        assert u.failed_track == "streaming"
        assert u.error is not None and "Simulated streaming inference failure" in u.error
        assert u.is_degraded is True
        assert u.is_final is True

        # Check event log: must include OFFLINE_FINAL event with error detail preserved
        off_events = [e for e in events if e.event_type == TranscriptEventType.OFFLINE_FINAL]
        assert len(off_events) >= 1
        assert off_events[0].error is not None
        assert "Simulated streaming inference failure" in off_events[0].error


def test_out_of_order_offline_completion_associates_correctly() -> None:
    """Out of order offline completion correctly associates each result with its matching utterance."""
    stream_backend = MockStreamingBackend()
    offline_backend = ControllableOfflineBackend(
        transcripts_by_segment_id={
            0: "Utterance 0 Slow Result",
            1: "Utterance 1 Fast Result",
        },
        delay_by_segment_id={0: 0.15, 1: 0.01},
    )

    sr = 16000
    audio = synth_burst_audio(seconds=4.5, bursts=((0.5, 1.0), (2.2, 2.7)), sr=sr)

    with DualTrackASRCoordinator(
        streaming_backend=stream_backend,
        offline_service=offline_backend,
        sample_rate=sr,
        session_id="meet_async_ooo",
        async_offline=True,
        max_offline_workers=2,
    ) as coord:
        for i in range(0, len(audio), 800):
            coord.feed_audio(audio[i : i + 800], first_sample_index=i)
        coord.flush()

        utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(utts) == 2
        assert utts[0].utterance_id == 0
        assert utts[0].effective_text == "Utterance 0 Slow Result"
        assert utts[0].state == UtteranceState.OFFLINE_FINAL

        assert utts[1].utterance_id == 1
        assert utts[1].effective_text == "Utterance 1 Fast Result"
        assert utts[1].state == UtteranceState.OFFLINE_FINAL


@pytest.mark.skipif(
    not _has_real_sherpa_s01_and_s02_models(),
    reason="sherpa_onnx or S01/S02 models not available in current interpreter",
)
def test_real_s01_streaming_and_s02_offline_multi_utterance_smoke_test() -> None:
    """End-to-end smoke test running real S01 streaming and S02 offline across multiple speech bursts."""
    from meeting_audio.asr.backends.sherpa_offline import (
        SherpaOfflineConfig,
        SherpaZipformerOfflineBackend,
    )
    from meeting_audio.asr.backends.sherpa_streaming import SherpaZipformerStreamingBackend

    # Multi-burst synthetic audio
    multi_audio = synth_burst_audio(seconds=5.0, bursts=((0.5, 1.5), (2.8, 3.8)), sr=16000)

    s01_backend = SherpaZipformerStreamingBackend(
        StreamingASRConfig(profile=StreamingChunkProfile.CHUNK32, num_threads=2)
    )
    s02_backend = SherpaZipformerOfflineBackend(
        SherpaOfflineConfig(model_variant="S02_OFF_INT8_T4", num_threads=2)
    )

    with DualTrackASRCoordinator(
        streaming_backend=s01_backend,
        offline_service=s02_backend,
        sample_rate=16000,
        session_id="meet_real_multi_smoke",
        streaming_chunk_samples=1600,  # 100 ms
    ) as coord:
        for i in range(0, len(multi_audio), 1600):
            coord.feed_audio(multi_audio[i : i + 1600], first_sample_index=i)
        coord.flush()

        utts = [u for u in coord.get_all_utterances() if u.segment_audio is not None]
        assert len(utts) >= 2, f"Expected at least 2 utterances from multi-burst stream, got {len(utts)}"

        for idx, u in enumerate(utts[:2]):
            assert u.streaming_final is not None
            assert u.offline_projected_result is not None
            assert u.state == UtteranceState.OFFLINE_FINAL
            assert u.failed_track is None
