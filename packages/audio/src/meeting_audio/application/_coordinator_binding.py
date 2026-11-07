"""Opt-in owner of an existing coordinator's application lifecycle.

No inference implementation lives here. The producer event log is the recovery
source because its callback API swallows exceptions. This binding is one writer
and one delivery consumer; callers must not reset/feed its coordinator directly.
"""

import asyncio
from collections import deque
from copy import deepcopy
from dataclasses import dataclass, replace

import numpy as np

from meeting_audio.application._observation_reliability import Identity, ObservationError
from meeting_audio.application._producer_retention import prune_owned_producer, revision_closed


class RuntimeGateError(RuntimeError):
    """Explicit backpressure, ordering or lifecycle gate; retained work is not silence."""


@dataclass(frozen=True)
class _Pending:
    event: object
    segment: object
    identity: Identity
    size: int


def _value(enum):
    return getattr(enum, "value", enum)


class CoordinatorBinding:
    """Application adapter for DualTrackASRCoordinator's existing listener/query API."""

    def __init__(self, coordinator, bridge, sink, *, queue_limit=32, byte_limit=32*1024*1024,
                 producer_lifecycle=False, retained_closed=32):
        if getattr(coordinator, "_mia_completed_binding", None) is not None:
            raise ValueError("coordinator already has an application binding")
        if coordinator.get_events():
            raise ValueError("attach before producer starts; existing log needs an explicit adoption contract")
        if coordinator.session_id != bridge.router.fsm._meeting_id:
            raise ValueError("coordinator session_id must match transcript meeting identity")
        if queue_limit < 1 or byte_limit < 1:
            raise ValueError("queue and byte limits must be positive")
        self.coordinator, self.bridge, self.sink = coordinator, bridge, sink
        self.queue_limit, self.byte_limit = queue_limit, byte_limit
        if retained_closed < 0 or retained_closed >= bridge.router.limit:
            if producer_lifecycle:
                raise ValueError("closed retention must be smaller than history capacity")
        self.producer_lifecycle, self.retained_closed = producer_lifecycle, retained_closed
        self._retired_source = -1
        self._flush_stage = None
        self._resync_preflush = None
        self._last_recovery = None
        self.epoch = 0
        self._epoch_floor = 0
        self._cursor = 0
        self._queue = deque()
        self._queued_bytes = 0
        self._lock = asyncio.Lock()
        self._task = None
        self._input = None
        self._input_origin = None
        self._producer_error = None
        self._transition = None
        self._closed = self._eof = False
        self._backpressure = False
        self.notifications = 0
        self.last_status = None
        self.listener_error = None
        self.last_producer_error = None
        # A private compatibility read preserves an already installed listener;
        # attachment requires exclusive ownership of the producer lifecycle.
        self._previous_listener = getattr(coordinator, "_event_listener", None)
        self._listener = self._on_event
        coordinator.set_event_listener(self._listener)
        coordinator._mia_completed_binding = self

    def _on_event(self, event):
        # Never query/copy audio or await under the producer's dispatch locks.
        self.notifications += 1
        if self._previous_listener is not None:
            try:
                self._previous_listener(event)
            except Exception as exc:
                self.listener_error = str(exc)

    def _collect(self):
        events = self.coordinator.get_events()
        if self._cursor > len(events):
            raise RuntimeGateError("producer log reset outside binding; session/epoch gate violated")
        self._backpressure = False
        while self._cursor < len(events):
            event = events[self._cursor]
            kind = _value(event.event_type)
            if event.utterance_id <= self._retired_source:
                raise ObservationError("retired producer source replay/revision; no content can be reapplied")
            if kind not in ("offline_final", "transcript_promoted"):
                self.last_status = kind
                if kind == "error":
                    self.last_producer_error = event
                self._cursor += 1
                continue
            result = event.projected_result
            if result is None or event.text != result.text:
                raise ObservationError("completed producer event has missing/conflicting full result")
            record = self.coordinator.get_utterance(event.utterance_id)
            if (record is None or record.session_id != self.coordinator.session_id
                    or record.segment_audio is None
                    or event.segment_id != record.segment_audio.segment_id):
                raise ObservationError("completed event has no matching retained source audio")
            size = record.segment_audio.waveform.nbytes + len(event.text.encode("utf-8"))
            if size > self.byte_limit:
                raise RuntimeGateError("one completed crop exceeds byte limit; producer retains it")
            if len(self._queue) >= self.queue_limit or self._queued_bytes + size > self.byte_limit:
                self._backpressure = True
                break  # Cursor stays on this event, still retained by producer.
            if isinstance(event.revision, bool) or not isinstance(event.revision, int):
                raise ObservationError("invalid producer source revision")
            identity = Identity(self.coordinator.session_id, self.epoch,
                                f"utterance:{event.utterance_id}", event.utterance_id,
                                event.revision, event.utterance_id)
            self._queue.append(_Pending(deepcopy(event), deepcopy(record.segment_audio), identity, size))
            self._queued_bytes += size
            self._cursor += 1

    def _predecessor_pending(self, utterance_id):
        for record in self.coordinator.get_all_utterances():
            if record.utterance_id >= utterance_id or record.utterance_id < self._epoch_floor:
                continue
            state = _value(record.offline_state)
            if record.segment_audio is None:
                continue
            if state not in ("completed", "failed", "skipped_invalid_audio",
                             "dropped_queue_full", "cancelled"):
                return True
            ledger = getattr(self.bridge.router.fsm, "_reliable_state", None)
            last = -1 if ledger is None or ledger.last_order[0] != self.epoch else ledger.last_order[1]
            if (state == "completed" and record.offline_projected_result is not None
                    and record.offline_projected_result.text and record.utterance_id > last):
                raise RuntimeGateError("earlier completed event not processed; retain queue and inspect ordering")
        return False

    async def _deliver(self):
        router = self.bridge.router
        while router.pending_output:
            payload = router.pending_output[0]
            await self.sink(payload)
            router._acknowledge(payload)

    async def _drain(self):
        await self._deliver()  # Repair delivery before acquiring more speaker evidence.
        while True:
            self._collect()
            if not self._queue:
                return
            self._queue = deque(sorted(self._queue, key=lambda p: (p.identity.ordinal,
                                                                  p.identity.revision)))
            pending = self._queue[0]
            if self._predecessor_pending(pending.event.utterance_id):
                return  # Async completion order is not source/audio order.
            event = pending.event
            # Producer OFFLINE_FINAL may carry a historical streaming error even
            # after offline succeeded. Its completed projected result is usable.
            self.last_status = "empty_completed" if event.text == "" else "completed"
            await self.bridge.accept_completed(pending.segment, event.projected_result,
                                                pending.identity, final=False)
            if self.producer_lifecycle and revision_closed(
                self.coordinator, self.coordinator.get_utterance(event.utterance_id), event
            ):
                self.bridge.router._finalize_content(pending.identity.unit)
            self._queue.popleft()
            self._queued_bytes -= pending.size
            await self._deliver()
            prune_owned_producer(self)

    async def _finish_task(self):
        if self._producer_error is not None:
            raise RuntimeGateError("producer may have mutated; retained input requires session recovery")
        if self._task is None:
            return
        try:
            result = await asyncio.shield(self._task)
        except asyncio.CancelledError:
            raise  # Worker and original input remain owned; resume awaits them.
        except Exception as exc:
            self._producer_error = exc
            raise RuntimeGateError("producer failed; input retained, automatic replay forbidden") from exc
        # The current synchronous producer returns offline ERROR events without
        # recording/dispatching them. Preserve that failure signal explicitly.
        if isinstance(result, (list, tuple)):
            for event in result:
                if _value(event.event_type) == "error":
                    self.last_producer_error = event
        self._task = None
        self._input = None
        self._input_origin = None

    async def _run(self, method, *args, **kwargs):
        if self._task is not None:
            raise RuntimeGateError("resume retained producer operation before another operation")
        self._task = asyncio.create_task(asyncio.to_thread(method, *args, **kwargs))
        await self._finish_task()

    async def feed(self, samples, first_sample_index=None):
        async with self._lock:
            if self._closed or self._eof:
                raise RuntimeGateError("session is closed or EOF; explicit reset/resync required")
            if (self._task is not None or self._producer_error is not None
                    or self._transition is not None or self._resync_preflush is not None):
                raise RuntimeGateError("resume retained input before feeding new audio")
            await self._drain()
            if self._backpressure or self._queue:
                raise RuntimeGateError("pending completed events apply audio backpressure")
            if self.producer_lifecycle:
                records = self.coordinator.get_all_utterances()
                retained_bytes = sum(r.segment_audio.waveform.nbytes for r in records
                                     if r.segment_audio is not None)
                handoff_bytes = sum(chunk.nbytes for chunk in getattr(
                    self.coordinator.handoff_buffer, "_buffer_chunks", ()))
                if (len(records) >= self.bridge.router.limit+self.queue_limit
                        or len(self.coordinator.get_events()) >= self.bridge.router.limit+self.queue_limit
                        or max(retained_bytes, handoff_bytes) > self.byte_limit):
                    raise RuntimeGateError("revision-eligible/failed producer retention applies backpressure")
            audio = np.asarray(samples)
            if audio.ndim != 1 or audio.dtype != np.float32 or not np.all(np.isfinite(audio)):
                raise ValueError("audio must be finite mono float32")
            if audio.nbytes > self.byte_limit:
                raise RuntimeGateError("input chunk exceeds byte limit before acquisition")
            if first_sample_index is not None:
                if (isinstance(first_sample_index, bool)
                        or not isinstance(first_sample_index, (int, np.integer))
                        or first_sample_index != self.coordinator.next_expected_sample):
                    raise ValueError("source index must be an integer at the producer's expected cursor")
                first_sample_index = int(first_sample_index)
            self._input = audio.copy()
            self._input.setflags(write=False)
            self._input_origin = (self.coordinator.session_id, self.epoch,
                                  self.coordinator.next_expected_sample, len(audio))
            await self._run(self.coordinator.feed_audio, self._input.copy(),
                            first_sample_index=first_sample_index)
            await self._drain()

    async def resume(self):
        async with self._lock:
            if self._transition is not None or self._resync_preflush is not None:
                raise RuntimeGateError("retry original lifecycle transition")
            await self._finish_task()
            await self._drain()

    async def _flush(self):
        if self._flush_stage is None:
            await self._finish_task()
            self._flush_stage = "producer"
            await self._run(self.coordinator.flush)
        elif self._flush_stage == "producer":
            await self._finish_task()
        self._flush_stage = "downstream"
        await self._drain()
        if self._queue or self._backpressure or self._unfinished_offline():
            raise RuntimeGateError("producer predecessors still pending; retry flush after completion")
        if not self.coordinator.wait_for_refinements(timeout=0):
            raise RuntimeGateError("refinement still running; public finalization deferred")
        if self.producer_lifecycle and self.coordinator.has_refinement:
            raise RuntimeGateError("refinement candidate may still be legally promoted; revision closure unproven")
        await self.bridge.flush()
        await self._deliver()

    async def flush(self):
        async with self._lock:
            if self._transition is not None or self._resync_preflush is not None:
                raise RuntimeGateError("retry original lifecycle transition")
            self._eof = True
            await self._flush()

    async def resync(self, first_sample_index):
        async with self._lock:
            if self.producer_lifecycle and self.coordinator.has_refinement:
                raise RuntimeGateError("refinement revision closure unproven; resync cannot finalize content")
            if self._closed:
                raise RuntimeGateError("closed session cannot resync")
            if (isinstance(first_sample_index, bool) or not isinstance(first_sample_index, int)
                    or first_sample_index < 0):
                raise ValueError("resync index must be a nonnegative integer")
            if self._transition is None:
                await self._finish_task()
                if self.coordinator.offline_scheduler is not None:
                    # Drain outside resync's outer producer lock, so async
                    # completion callbacks can acquire that lock before resync.
                    if self._resync_preflush is None:
                        self._resync_preflush = (first_sample_index, "producer")
                        await self._run(self.coordinator.flush)
                    elif self._resync_preflush[0] != first_sample_index:
                        raise RuntimeGateError("retry original resync preflush index")
                    elif self._resync_preflush[1] == "producer":
                        await self._finish_task()
                    self._resync_preflush = (first_sample_index, "downstream")
                    await self._drain()
                    if self._unfinished_offline():
                        raise RuntimeGateError("offline work pending before resync")
                self._transition = ("resync", first_sample_index)
                await self._run(self.coordinator.resync, first_sample_index)
            elif self._transition != ("resync", first_sample_index):
                raise RuntimeGateError("retry original lifecycle transition")
            else:
                await self._finish_task()
            await self._drain()
            if (self._queue or self._unfinished_offline()
                    or not self.coordinator.wait_for_refinements(timeout=0)):
                raise RuntimeGateError("old epoch work pending; epoch transition not committed")
            await self.bridge.flush()
            await self._deliver()
            self.epoch += 1
            self._epoch_floor = max((r.utterance_id for r in self.coordinator.get_all_utterances()),
                                    default=0)
            self._eof = False
            self._transition = None
            self._flush_stage = None
            self._resync_preflush = None

    async def reset(self):
        async with self._lock:
            if self._resync_preflush is not None:
                raise RuntimeGateError("retry original resync preflush")
            if self._closed:
                raise RuntimeGateError("closed session cannot reset")
            if self._transition is None:
                await self._flush()
                self._transition = ("reset", None)
                await self._run(self.coordinator.reset)
            elif self._transition != ("reset", None):
                raise RuntimeGateError("retry original lifecycle transition")
            else:
                await self._finish_task()
            self._cursor = 0
            self._epoch_floor = 0
            self._retired_source = -1
            self.epoch += 1
            self._eof = False
            self._transition = None
            self._flush_stage = None

    async def close(self):
        async with self._lock:
            if self._resync_preflush is not None:
                raise RuntimeGateError("retry original resync preflush")
            if self._closed:
                return
            self._eof = True
            if self._transition is None:
                await self._flush()  # Producer.close sets closed BEFORE flush: flush explicitly first.
                self._transition = ("close", None)
                await self._run(self.coordinator.close)
            elif self._transition != ("close", None):
                raise RuntimeGateError("retry original lifecycle transition")
            else:
                await self._finish_task()
            if getattr(self.coordinator, "_event_listener", self._listener) is self._listener:
                self.coordinator.set_event_listener(self._previous_listener)
            self._closed = True
            self._transition = None

    @property
    def pending_audio_bytes(self):
        return self._queued_bytes + (0 if self._input is None else self._input.nbytes)

    def _unfinished_offline(self):
        return any(r.segment_audio is not None and _value(r.offline_state) in (
            "not_requested", "queued", "running"
        ) for r in self.coordinator.get_all_utterances())

    async def recover_diarizer(self, recovery_id):
        """Explicit replacement mapping after a poisoned diarizer, never producer replay."""
        async with self._lock:
            if not isinstance(recovery_id, str) or not recovery_id.strip():
                raise ValueError("recovery needs a stable nonblank operation ID")
            if self._last_recovery is not None and self._last_recovery[0] == recovery_id:
                await self._drain()
                return self._last_recovery
            if (not self.producer_lifecycle or self.coordinator.has_refinement
                    or self._producer_error is not None or self._task is not None
                    or self.bridge._poisoned_epoch != self.epoch or not self._queue):
                raise RuntimeGateError("automatic mapping is unsafe; preserve source for manual session recovery")
            await self._deliver()
            state = getattr(self.bridge.router.fsm, "_reliable_state", None)
            if state is not None and any(not all(s.is_final for s in u.snapshots)
                                         for u in state.contents.values()):
                raise RuntimeGateError("old tentative content must close before recovery mapping")
            await self.bridge.flush()
            await self._deliver()
            old_epoch = self.epoch
            self.epoch += 1
            self._epoch_floor = min(p.identity.ordinal for p in self._queue)
            self._queue = deque(replace(p, identity=replace(p.identity, epoch=self.epoch))
                                for p in self._queue)
            self._last_recovery = (recovery_id, old_epoch, self.epoch)
            await self._drain()
            return self._last_recovery

    def recovery_snapshot(self):
        """In-memory operator export; not a persisted checkpoint or blind retry command."""
        return {"session": self.coordinator.session_id, "epoch": self.epoch,
                "input": None if self._input is None else self._input.copy(),
                "input_origin": self._input_origin,
                "pending": tuple(self._queue), "outbox": self.bridge.router.pending_output,
                "producer_error": None if self._producer_error is None else str(self._producer_error),
                "replacement": self._last_recovery}
