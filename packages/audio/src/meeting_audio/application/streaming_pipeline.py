"""Real-Time Audio Streaming Pipeline Orchestrator (Layer 1).

Implements Algorithm 1 (ProcessChunk & CloseMeeting) from
``docs/W2-Concept/sections/audio_asr.tex``:
1. Appends incoming PCM audio into a bounded, non-blocking ``RingBuffer``.
2. Slices available overlapping windows via ``SlidingWindowSlicer``.
3. Dispatches each window concurrently to ``SpeechRecognizerPort`` and
   ``SpeakerDiarizerPort`` using ``asyncio.gather``.
4. Projects slice-relative word timestamps onto the global meeting timeline.
5. Reconciles tokens and speaker labels through ``ReconciliationFSM``.
6. Serializes emitted snapshots into ``TranscriptSegment`` v0.1.0 records.
7. Drains tail audio and flushes open segments on meeting closure.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from copy import deepcopy
from typing import Literal

import numpy as np

from meeting_audio.application.reconciliation_fsm import ReconciliationFSM
from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.application.sliding_window import SlidingWindowSlicer
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.audio_source import AudioSourcePort
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort
from meeting_contracts.models.transcript import TranscriptSegment

PcmFormat = Literal["int16", "float32"]


class StreamingPipeline:
    """End-to-end streaming orchestrator for Layer 1 audio processing."""

    def __init__(
        self,
        meeting_id: str,
        recognizer: SpeechRecognizerPort,
        diarizer: SpeakerDiarizerPort,
        config: PipelineConfig | None = None,
        on_backpressure: Callable[[int], None] | None = None,
    ) -> None:
        if not meeting_id or not meeting_id.strip():
            raise ValueError("meeting_id must not be blank")

        self._meeting_id = meeting_id
        self._config = config or PipelineConfig()
        self._recognizer = recognizer
        self._diarizer = diarizer

        self._ring_buffer = RingBuffer(
            sample_rate=self._config.sample_rate,
            duration_s=self._config.ring_buffer_duration_s,
            on_backpressure=on_backpressure,
        )
        self._slicer = SlidingWindowSlicer(
            ring_buffer=self._ring_buffer,
            config=self._config,
        )
        self._fsm = ReconciliationFSM(
            meeting_id=self._meeting_id,
            config=self._config,
        )
        self._pending_segments: list[TranscriptSegment] = []
        self._operation_lock = asyncio.Lock()
        self._acquired_slice = None

    @property
    def meeting_id(self) -> str:
        return self._meeting_id

    @property
    def config(self) -> PipelineConfig:
        return self._config

    @property
    def ring_buffer(self) -> RingBuffer:
        return self._ring_buffer

    @property
    def slicer(self) -> SlidingWindowSlicer:
        return self._slicer

    @property
    def fsm(self) -> ReconciliationFSM:
        return self._fsm

    def drain_pending_segments(self) -> list[TranscriptSegment]:
        """Return and clear any buffered segments from previously committed windows."""
        emitted = list(self._pending_segments)
        self._pending_segments.clear()
        return emitted

    async def process_samples(self, samples: np.ndarray) -> list[TranscriptSegment]:
        """Write float32 samples into the ring buffer and process all ready windows.

        Each window is peeked first and only committed (advancing the ring buffer
        read pointer) after ASR and diarization both succeed (F-03). If an
        inference exception occurs mid-batch, unprocessed windows remain in the
        ring buffer and segments from earlier windows stay in `_pending_segments`
        until drained or returned on the next call.
        """
        async with self._operation_lock:
            return await self._process_samples_locked(samples)

    async def _process_samples_locked(self, samples):
        if len(samples) > 0 and self._acquired_slice is not None:
            raise ValueError("retry pending serialized window without new audio first")
        if len(samples) > 0:
            self._ring_buffer.write(samples)

        if (
            len(samples) == 0
            and not self._pending_segments
            and self._ring_buffer.available_samples < self._config.window_samples
        ):
            return []

        while (peeked := self._slicer.peek_next_slice()) is not None:
            audio_slice, had_discontinuity = peeked
            words_rel, speaker = await self._acquire_slice(audio_slice, "window")
            candidate = deepcopy(self._fsm)
            snapshots = []
            if had_discontinuity:
                flushed = candidate.flush_on_meeting_closure()
                if flushed is not None:
                    snapshots.append(flushed)
            words_abs = self._project_timestamps(
                words_rel, audio_slice.start_ms, audio_slice.end_ms
            )
            snapshots.extend(candidate.process_all(words=words_abs, speaker=speaker))
            payloads = [to_transcript_segment(snap) for snap in snapshots]
            self._slicer.commit_slice()
            self._fsm.__dict__.update(candidate.__dict__)
            self._pending_segments.extend(payloads)
            self._acquired_slice = None

        return self.drain_pending_segments()

    async def process_pcm_bytes(
        self,
        chunk: bytes,
        pcm_format: PcmFormat = "int16",
    ) -> list[TranscriptSegment]:
        """Decode raw PCM bytes into float32 samples in [-1.0, 1.0] and process."""
        if not chunk:
            return []
        samples = self.decode_pcm_bytes(chunk, pcm_format=pcm_format)
        return await self.process_samples(samples)

    async def close_meeting(self, zero_pad_tail: bool = True) -> list[TranscriptSegment]:
        """Execute meeting closure cycle: drain tail audio and finalize active segment."""
        async with self._operation_lock:
            return await self._close_meeting_locked(zero_pad_tail)

    async def _close_meeting_locked(self, zero_pad_tail):
        if self._acquired_slice is not None and self._acquired_slice[0][0] == "window":
            # Finish the exact failed window before switching to tail semantics.
            recovered = await self._process_samples_locked(np.empty(0, dtype=np.float32))
            self._pending_segments.extend(recovered)
        candidate = deepcopy(self._fsm)
        had_discontinuity = self._ring_buffer.read_pointer > self._slicer._expected_read_pointer
        tail_slice = self._slicer._peek_tail(zero_pad=zero_pad_tail)
        snapshots = []
        if tail_slice is not None:
            if had_discontinuity:
                flushed_before_tail = candidate.flush_on_meeting_closure()
                if flushed_before_tail is not None:
                    snapshots.append(flushed_before_tail)
            words_rel, speaker = await self._acquire_slice(tail_slice, "tail")
            words_abs = self._project_timestamps(words_rel, tail_slice.start_ms, tail_slice.end_ms)
            snapshots.extend(candidate.process_all(words=words_abs, speaker=speaker))
        flushed = candidate.flush_on_meeting_closure()
        if flushed is not None:
            snapshots.append(flushed)
        payloads = [to_transcript_segment(snap) for snap in snapshots]
        self._slicer.consume_discontinuity()
        self._slicer.drain_tail(zero_pad=zero_pad_tail)
        self._fsm.__dict__.update(candidate.__dict__)
        self._pending_segments.extend(payloads)
        self._acquired_slice = None
        return self.drain_pending_segments()

    async def run_stream(
        self,
        source: AudioSourcePort,
        pcm_format: PcmFormat = "int16",
    ) -> AsyncIterator[TranscriptSegment]:
        """Consume an AudioSourcePort stream and yield TranscriptSegment records."""
        async for chunk in source.stream_chunks():
            for segment in await self.process_pcm_bytes(chunk, pcm_format=pcm_format):
                yield segment

        for segment in await self.close_meeting():
            yield segment

    async def _process_slice(self, audio_slice: AudioSlice) -> list[TranscriptSegment]:
        """Run ASR and diarization concurrently on a slice and feed the FSM."""
        words_rel, speaker = await asyncio.gather(
            self._recognizer.transcribe(audio_slice),
            self._diarizer.diarize(audio_slice),
        )
        words_abs = self._project_timestamps(
            words_rel, audio_slice.start_ms, audio_slice.end_ms
        )
        snapshots = self._fsm.process_all(words=words_abs, speaker=speaker)
        return [to_transcript_segment(snap) for snap in snapshots]

    async def _acquire_slice(self, audio_slice, kind):
        key = (kind, audio_slice.start_ms, audio_slice.end_ms, audio_slice.num_samples)
        if self._acquired_slice is not None:
            old_key, results = self._acquired_slice
            if old_key != key:
                raise ValueError("pending acquisition identity differs; retry original operation")
            return results
        results = await asyncio.gather(
            self._recognizer.transcribe(audio_slice), self._diarizer.diarize(audio_slice)
        )
        self._acquired_slice = key, results
        return results

    @staticmethod
    def _project_timestamps(
        words: list[WordResult],
        slice_start_ms: int,
        slice_end_ms: int | None = None,
    ) -> list[WordResult]:
        """Project slice-relative word intervals onto the global meeting timeline.

        When `slice_end_ms` is provided (e.g., on a zero-padded tail slice whose
        `end_ms` reflects real audio duration), any word starting at or after
        `slice_end_ms` is dropped and word end times are clamped to `slice_end_ms`.
        """
        projected: list[WordResult] = []
        for w in words:
            abs_start = slice_start_ms + w.start_ms
            abs_end = slice_start_ms + w.end_ms
            if slice_end_ms is not None:
                if abs_start >= slice_end_ms:
                    continue
                abs_end = min(abs_end, slice_end_ms)
            projected.append(
                WordResult(
                    word=w.word,
                    start_ms=abs_start,
                    end_ms=abs_end,
                    confidence=w.confidence,
                )
            )
        return projected

    @staticmethod
    def decode_pcm_bytes(chunk: bytes, pcm_format: PcmFormat = "int16") -> np.ndarray:
        """Convert raw PCM bytes into a normalized 1-D float32 numpy array."""
        if pcm_format == "int16":
            if len(chunk) % 2 != 0:
                raise ValueError("int16 PCM byte chunk length must be a multiple of 2")
            raw = np.frombuffer(chunk, dtype=np.int16)
            return (raw.astype(np.float32) / 32768.0).copy()
        if pcm_format == "float32":
            if len(chunk) % 4 != 0:
                raise ValueError("float32 PCM byte chunk length must be a multiple of 4")
            return np.frombuffer(chunk, dtype=np.float32).copy()
        raise ValueError(f"Unsupported pcm_format: {pcm_format!r}")
