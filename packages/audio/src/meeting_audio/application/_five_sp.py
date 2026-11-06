"""Opt-in v1 window/source compatibility; existing binding owns result processing.

One session, origin zero, one writer. No model or public-port implementation.
Failures after acquisition latch this adapter: never replay a possibly consumed window.
"""

import asyncio
import hashlib
from collections import deque
from numbers import Integral

import numpy as np

from meeting_audio.application._coordinator_binding import RuntimeGateError
from meeting_audio.application.ring_buffer import RingBuffer
from meeting_audio.application.sliding_window import SlidingWindowSlicer
from meeting_audio.domain.pipeline_config import PipelineConfig


def _index(value, name):
    if isinstance(value, bool) or not isinstance(value, Integral) or value < 0:
        raise ValueError(f"{name} must be a nonnegative integer")
    return int(value)


def _audio(samples):
    audio = np.asarray(samples)
    if audio.ndim != 1 or audio.dtype != np.float32 or not np.all(np.isfinite(audio)):
        raise ValueError("audio must be finite mono float32")
    if np.any(np.abs(audio) > 1):
        raise ValueError("audio must be in [-1, 1]")
    return audio


class WindowSourceAdapter:
    """Internal v1: AudioSlice + integer provenance → unseen native source suffix.

    Latest exact duplicate is a no-op; older/out-of-order windows are rejected.
    The binding retains producer/result errors; this layer forbids automatic replay.
    """

    def __init__(self, binding):
        if binding.coordinator.next_expected_sample != 0:
            raise ValueError("attach window source before native producer starts")
        self.binding = binding
        self.cursor = self.next_window_id = 0
        self.last_record = None
        self._last = None
        self.failed = False
        self._lock = asyncio.Lock()
        self._source_hash = hashlib.sha256()

    @property
    def source_sha256(self):
        return self._source_hash.hexdigest()

    async def accept(self, window, *, start_sample, window_id, tail=False):
        async with self._lock:
            if self.failed:
                raise RuntimeGateError("window source failed; no automatic audio replay")
            if self.binding.coordinator.next_expected_sample != self.cursor:
                raise RuntimeGateError("producer cursor changed outside source owner")
            start = _index(start_sample, "window start")
            number = _index(window_id, "window ID")
            audio = _audio(window.samples).copy()
            rate = self.binding.coordinator.sample_rate
            end = start + len(audio)
            if (not len(audio) or window.sample_rate != rate or
                    window.start_ms != start*1000//rate or window.end_ms != end*1000//rate):
                raise ValueError("window sample rate/duration/provenance mismatch; padding forbidden")
            digest = hashlib.sha256(audio.astype('<f4', copy=False).tobytes()).hexdigest()
            key = (number, start, end, rate, bool(tail), digest)
            if self._last is not None and key == self._last[0]:
                return False
            if number != self.next_window_id or start > self.cursor or end <= self.cursor:
                raise ValueError("missing, stale or out-of-order source window")
            overlap = self.cursor - start
            if self._last is not None:
                _, prior_start, prior = self._last
                if start < prior_start or not np.array_equal(
                    prior[start-prior_start:self.cursor-prior_start], audio[:overlap]
                ):
                    raise ValueError("conflicting overlap samples/provenance")
            elif start != 0:
                raise ValueError("first window must start at source origin zero")
            unseen = audio[overlap:].copy()
            try:
                await self.binding.feed(unseen, first_sample_index=self.cursor)
                if self.binding.coordinator.next_expected_sample != end:
                    raise RuntimeGateError("producer failed to consume the complete source suffix")
            except BaseException:
                self.failed = True
                raise
            self._source_hash.update(unseen.astype('<f4', copy=False).tobytes())
            self.last_record = {
                "boundary_version": "f1-window-source-v1", "window_id": number,
                "start_sample": start, "end_sample": end, "overlap_samples": overlap,
                "feed_start": self.cursor, "feed_end": end, "tail": bool(tail),
                "sample_rate": rate, "window_sha256": digest,
            }
            self.cursor = end
            self.next_window_id += 1
            audio.setflags(write=False)
            self._last = (key, start, audio)
            return True


class FiveSPPipeline:
    """Authentic ring/slicer feeding an existing completed-result binding.

    Result path remains CP1 → existing FSM → serializer/sink. Configured ring
    capacity is an admission limit, not permission to overwrite unread audio.
    Trace retention is bounded; source count/hash cover the whole accepted session.
    """

    def __init__(self, binding, config=None):
        self.config = config or PipelineConfig(sample_rate=binding.coordinator.sample_rate)
        if self.config.sample_rate != binding.coordinator.sample_rate:
            raise ValueError("pipeline and native sample rates differ")
        if self.config.stride_samples < 1:
            raise ValueError("stride must contain at least one sample")
        self.binding = binding
        self.ring = RingBuffer(capacity=self.config.ring_buffer_samples,
                               sample_rate=self.config.sample_rate)
        if self.ring.capacity < self.config.window_samples:
            raise ValueError("ring must hold one complete window")
        self.slicer = SlidingWindowSlicer(self.ring, self.config)
        self.source = WindowSourceAdapter(binding)
        self.window_trace = deque(maxlen=128)
        self.received_samples = 0
        self._read = 0
        self._lock = asyncio.Lock()
        self._eof = self._closed = False

    def _owned(self):
        if self.binding.coordinator.next_expected_sample != self.source.cursor:
            raise RuntimeGateError("native producer changed outside pipeline owner")
        if self.ring.write_pointer != self.received_samples or self.ring.read_pointer != self._read:
            raise RuntimeGateError("ring changed outside pipeline owner; possible audio loss")
        if self.source.failed:
            raise RuntimeGateError("retained failed source window needs explicit session recovery")

    async def _windows(self):
        while (peeked := self.slicer.peek_next_slice()) is not None:
            window, discontinuity = peeked
            if discontinuity:
                raise RuntimeGateError("ring discontinuity; source audio loss is not permitted")
            await self.source.accept(window, start_sample=self.slicer.current_start_sample,
                                     window_id=self.source.next_window_id)
            self.slicer.commit_slice()
            self._read = self.ring.read_pointer
            self.window_trace.append(dict(self.source.last_record))

    async def feed(self, samples, *, first_sample_index):
        async with self._lock:
            self._owned()
            if self._eof:
                raise RuntimeGateError("EOF already acquired; new input needs a new session")
            if _index(first_sample_index, "source index") != self.received_samples:
                raise ValueError("source chunks must be contiguous and exactly once")
            audio = _audio(samples).copy()
            if len(audio) > self.ring.capacity - self.ring.available_samples:
                raise RuntimeGateError("ring admission would overwrite unread audio; split input")
            if self.ring.write(audio):
                raise RuntimeGateError("unexpected ring overflow")
            self.received_samples += len(audio)
            await self._windows()

    async def close(self):
        async with self._lock:
            self._owned()
            if self._closed:
                return
            self._eof = True
            await self._windows()
            # Existing non-consuming preview keeps ownership until native feed succeeds.
            tail = self.slicer._peek_tail(zero_pad=False)
            if tail is not None:
                await self.source.accept(tail, start_sample=self.slicer.current_start_sample,
                                         window_id=self.source.next_window_id, tail=True)
                self.window_trace.append(dict(self.source.last_record))
            self.slicer.drain_tail(zero_pad=False)
            self._read = self.ring.read_pointer
            if self.source.cursor != self.received_samples:
                raise RuntimeGateError("EOF source coverage is incomplete")
            await self.binding.close()  # Existing producer preflush, FSM finalization and sink.
            self._closed = True
