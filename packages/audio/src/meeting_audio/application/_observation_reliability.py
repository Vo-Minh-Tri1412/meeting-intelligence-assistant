"""Internal completed-result route. No model, port or transcript-schema changes.

Source/content ordinals are producer-assigned, monotonic within an epoch. A
retired ordinal is rejected explicitly, never treated as a new observation.
Only identical content identity authorizes replacement of overlapping text.
"""

import asyncio
from collections import OrderedDict, deque
from copy import deepcopy
from dataclasses import dataclass, field, replace
from threading import RLock

from meeting_audio.application._asr_normalization import (
    Coordinates,
    Coverage,
    CropBounds,
    NormalizedResult,
    Provenance,
    normalize_asr_result,
)
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.application.word_speaker_aligner import assign_speakers_to_words
from meeting_audio.domain.speaker_turn import SpeakerTurn


class ObservationError(ValueError):
    """Invalid, conflicting, stale or unsupported observation; never silence."""


@dataclass(frozen=True)
class Identity:
    session: str
    epoch: int
    source: str
    ordinal: int
    revision: int
    content: int

    def __post_init__(self):
        if not self.session.strip() or not self.source.strip():
            raise ObservationError("blank identity")
        for value in (self.epoch, self.ordinal, self.revision, self.content):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ObservationError("identity ordinals must be nonnegative integers")

    @property
    def base(self):
        return self.epoch, self.source

    @property
    def order(self):
        return self.epoch, self.ordinal

    @property
    def unit(self):
        return self.epoch, self.content


@dataclass(frozen=True)
class Observation:
    identity: Identity
    result: NormalizedResult
    start_ms: int
    end_ms: int
    support_start_ms: int
    support_end_ms: int
    turns: tuple[SpeakerTurn, ...] = ()
    final: bool = False

    def __post_init__(self):
        if not isinstance(self.final, bool):
            raise ObservationError("final must be boolean")
        if not self.result.valid:
            raise ObservationError(f"invalid normalized result: {self.result.issues!r}")
        if not isinstance(self.turns, tuple) or not all(isinstance(t, SpeakerTurn) for t in self.turns):
            raise ObservationError("turns must be an immutable SpeakerTurn tuple")
        for value in (self.start_ms, self.end_ms, self.support_start_ms, self.support_end_ms):
            if isinstance(value, bool) or not isinstance(value, int):
                raise ObservationError("observation bounds must be integer milliseconds")
        if not (0 <= self.start_ms < self.end_ms and 0 <= self.support_start_ms < self.support_end_ms):
            raise ObservationError("invalid observation bounds")
        crop = self.result.crop
        if (self.support_start_ms, self.support_end_ms) != (
            round(crop.start_s * 1000), round(crop.end_s * 1000)
        ):
            raise ObservationError("support must conservatively cover the entire acquired crop")
        if (self.start_ms < round(crop.start_s * 1000)
                or self.end_ms > round(crop.end_s * 1000)):
            raise ObservationError("content interval exceeds crop")
        if any(t.start_ms < self.support_start_ms or t.end_ms > self.support_end_ms for t in self.turns):
            raise ObservationError("speaker support does not contain its turn evidence")


@dataclass
class _Content:
    text: str
    start: int
    end: int
    cuts: tuple[int, ...]
    snapshots: list
    # One replaceable evidence entry per source, never per retry or word.
    evidence: OrderedDict = field(default_factory=OrderedDict)
    support: tuple | None = None


@dataclass
class _State:
    history: OrderedDict = field(default_factory=OrderedDict)
    contents: OrderedDict = field(default_factory=OrderedDict)
    last_order: tuple[int, int] = (-1, -1)
    retired_order: tuple[int, int] = (-1, -1)
    retired_content: tuple[int, int] = (-1, -1)
    closed_epoch: int = -1
    speaker_support: OrderedDict = field(default_factory=OrderedDict)


def remember_closed_support(state, key, unit, limit):
    if unit.support is not None:
        state.speaker_support[key] = unit.support
        state.speaker_support = OrderedDict(sorted(state.speaker_support.items()))
        while len(state.speaker_support) > limit:
            state.speaker_support.popitem(last=False)


def cross_content_speaker(state, key, current, threshold):
    """EXPERIMENTAL: closed recognition evidence + current crop, temporal disjointness.

    This establishes distinct audio support, not statistical independence or
    calibrated speaker accuracy. Tentative prior units never contribute votes.
    """
    evidence = [(unit, support) for unit, support in state.speaker_support.items()
                if unit[0] == key[0] and unit < key]
    evidence.append((key, current))
    candidate, end, votes = None, -1, 0
    for _, (speaker, left, right) in evidence:
        if speaker is None:
            candidate, end, votes = None, -1, 0
        elif speaker != candidate:
            candidate, end, votes = speaker, right, 1
        elif left >= end:
            end, votes = right, votes+1
    return candidate if votes >= threshold else None


@dataclass(frozen=True)
class _AlignmentWord:
    """Structural aligner input: legacy WordResult cannot represent absent confidence."""

    word: str
    start_ms: int
    end_ms: int
    confidence: float | None


def _runs(observation):
    """Partition only on complete exact text mapping + explicit MODEL timing."""
    result = observation.result
    text = result.original_text
    words = result.words or ()
    if (result.coverage is Coverage.COMPLETE and words
            and all(w.provenance is Provenance.MODEL and w.text_span for w in words)):
        # The existing aligner only uses time/speaker evidence for attribution.
        # Its structural input retains absent ASR confidence without guessing.
        timed = [_AlignmentWord(w.text, round(w.session_start_s * 1000),
                                round(w.session_end_s * 1000), w.confidence) for w in words]
        attributed = assign_speakers_to_words(timed, observation.turns)
        attributed = [replace(w, speaker_id=None) if w.speaker_confidence <= 0 else w
                      for w in attributed]
        cuts, speakers = [0], [attributed[0].speaker_id]
        for i in range(1, len(words)):
            if attributed[i].speaker_id != speakers[-1]:
                cuts.append(words[i].text_span[0])
                speakers.append(attributed[i].speaker_id)
        cuts.append(len(text))
        # Whitespace-only pieces cannot be represented as TranscriptSegment.
        if all(text[a:b].strip() for a, b in zip(cuts, cuts[1:])):
            return tuple(cuts), tuple(speakers)
    # Untimed/mixed/unknown provenance: only homogeneous, full-interval speaker
    # evidence can label the whole text. Otherwise preserve unknown.
    eligible = [t for t in observation.turns if t.overlap_ms(observation.start_ms, observation.end_ms)]
    speaker = None
    if (eligible and all(not t.is_overlap and t.speaker_id is not None and t.confidence > 0
                         for t in eligible)
            and len({t.speaker_id for t in eligible}) == 1):
        cursor = observation.start_ms
        for turn in sorted(eligible, key=lambda t: t.start_ms):
            if turn.start_ms > cursor:
                break
            cursor = max(cursor, turn.end_ms)
        if cursor >= observation.end_ms:
            speaker = eligible[0].speaker_id
    return (0, len(text)), (speaker,)


def _stable_speakers(content, threshold):
    """S1: unknown breaks confirmation; overlapping supports add no vote."""
    answers = []
    for index in range(len(content.snapshots)):
        candidate, support_end, votes = None, -1, 0
        for speakers, left, right in content.evidence.values():
            speaker = speakers[index]
            if speaker is None:
                candidate, support_end, votes = None, -1, 0
            elif speaker != candidate:
                candidate, support_end, votes = speaker, right, 1
            elif left >= support_end:
                votes += 1
                support_end = right
        answers.append(candidate if votes >= threshold else None)
    return answers


def _bounds_for_runs(observation, cuts):
    if len(cuts) == 2:
        return ((observation.start_ms, observation.end_ms),)
    bounds = []
    for left, right in zip(cuts, cuts[1:]):
        words = [w for w in observation.result.words
                 if w.text_span and left <= w.text_span[0] < right]
        bounds.append((round(min(w.session_start_s for w in words) * 1000),
                       round(max(w.session_end_s for w in words) * 1000)))
    return tuple(bounds)


def apply_observation(fsm, observation, limit):
    """Called only by the FSM on a candidate copy; FSM allocates every ID."""
    if fsm._active is not None:
        raise ObservationError("do not mix active legacy and normalized lifecycle")
    state = getattr(fsm, "_reliable_state", None)
    if state is None:
        state = fsm._reliable_state = _State()
    key = observation.identity
    if key.session != fsm._meeting_id:
        raise ObservationError("session mismatch")
    old = state.history.get(key.base)
    if old is not None:
        if key.revision == old.identity.revision:
            if observation == old:
                return []
            raise ObservationError("conflicting payload for identical observation")
        if key.revision < old.identity.revision:
            raise ObservationError("stale source revision")
        if (key.ordinal, key.content) != (old.identity.ordinal, old.identity.content):
            raise ObservationError("revision changed source identity mapping")
    else:
        if key.order <= max(state.last_order, state.retired_order):
            raise ObservationError("stale or out-of-order observation")
    if key.epoch <= state.closed_epoch:
        raise ObservationError("epoch is closed")
    if old is not None and key.epoch < state.last_order[0]:
        raise ObservationError("revision belongs to an old epoch")

    output = []
    if key.epoch > state.last_order[0]:
        for unit in state.contents.values():
            output.extend(fsm._finish_reliable_unit(unit))
    content = state.contents.get(key.unit)
    if content is not None and all(s.is_final for s in content.snapshots):
        raise ObservationError("finalized content cannot be revised or restructured")
    text = observation.result.original_text
    if text and not text.strip():
        raise ObservationError("whitespace-only text cannot fit TranscriptSegment v0.1")
    if content is None and text:
        if key.unit <= state.retired_content or (state.contents and key.unit <= next(reversed(state.contents))):
            raise ObservationError("content ordinal is not new")
        for other_key, other in state.contents.items():
            if (other_key[0] == key.epoch and observation.start_ms < other.end
                    and observation.end_ms > other.start):
                raise ObservationError("overlapping text needs the same content identity")
        cuts, speakers = _runs(observation)
        run_bounds = _bounds_for_runs(observation, cuts)
        snapshots = [fsm._allocate_reliable_segment(text[a:b], *bounds)
                     for (a, b), bounds in zip(zip(cuts, cuts[1:]), run_bounds)]
        content = _Content(text, observation.start_ms, observation.end_ms, cuts, snapshots)
        state.contents[key.unit] = content
    if content is not None and text:
        for other_key, other in state.contents.items():
            if (other_key != key.unit and other_key[0] == key.epoch
                    and observation.start_ms < other.end and observation.end_ms > other.start):
                raise ObservationError("revised content overlaps another published identity")
        cuts, speakers = _runs(observation)
        run_bounds = _bounds_for_runs(observation, cuts)
        if len(content.snapshots) > 1 and text != content.text:
            raise ObservationError("text correction needs an approved stable run mapping")
        if cuts != content.cuts and (len(content.snapshots) > 1 or len(cuts) > 2):
            # Published partitions never split into new IDs. Evidence that no
            # longer matches the partition cannot safely name its speaker.
            speakers = (None,) * len(content.snapshots)
            run_bounds = tuple((s.start_ms, s.end_ms) for s in content.snapshots)
        content.text = text
        content.start, content.end = observation.start_ms, observation.end_ms
        if len(content.snapshots) == 1:
            content.cuts = (0, len(text))
        if key.base not in content.evidence and len(content.evidence) >= limit:
            raise ObservationError("active evidence capacity exhausted; nothing discarded")
        content.evidence[key.base] = (speakers, observation.support_start_ms, observation.support_end_ms)
        stable = _stable_speakers(content, fsm._stability_threshold)
        content.support = (speakers[0] if len(speakers) == 1 else None,
                           observation.support_start_ms, observation.support_end_ms)
        if getattr(fsm, "_experimental_speakers", False):
            stable = [None] * len(content.snapshots)
            if len(content.snapshots) == 1:
                speaker = cross_content_speaker(state, key.unit, content.support,
                                                fsm._stability_threshold)
                stable = [None if speaker is None else f"e{key.epoch}:{speaker}"]
        for index, snapshot in enumerate(content.snapshots):
            left, right = content.cuts[index:index + 2]
            updated = replace(snapshot, text=text[left:right], speaker_id=stable[index],
                              start_ms=run_bounds[index][0], end_ms=run_bounds[index][1])
            if updated != snapshot or old is None and key.unit not in {
                item.identity.unit for item in state.history.values()
            }:
                updated = fsm._revise_reliable_segment(updated, initial=snapshot.revision == 0)
                content.snapshots[index] = updated
                output.append(updated)
        if observation.final:
            output.extend(fsm._finish_reliable_unit(content))
            remember_closed_support(state, key.unit, content, limit)
    state.history[key.base] = observation
    state.history.move_to_end(key.base)
    state.last_order = max(state.last_order, key.order)
    while len(state.history) > limit:
        _, retired = state.history.popitem(last=False)
        state.retired_order = max(state.retired_order, retired.identity.order)
    while len(state.contents) > limit:
        first_key, first = next(iter(state.contents.items()))
        if not all(s.is_final for s in first.snapshots):
            raise ObservationError("active content capacity exhausted; nothing discarded")
        state.contents.pop(first_key)
        state.retired_content = max(state.retired_content, first_key)
    return output


class ResultTranscriptRouter:
    """Internal opt-in completed-result adapter; all lifecycle lives in its FSM.

    Single-writer RLock covers candidate/serialize/commit/outbox. Delivery callback
    is acknowledged only on success; retry reuses identical immutable payloads.
    No cross-process exactly-once guarantee. Do not reenter from callbacks.
    """

    def __init__(self, fsm, *, history_limit=256, serializer=to_transcript_segment,
                 experimental_speakers=False):
        if history_limit < 1:
            raise ValueError("history_limit must be positive")
        self.fsm = fsm
        self.fsm._experimental_speakers = experimental_speakers
        self.limit = history_limit
        self.serializer = serializer
        self._outbox = deque()
        self._lock = RLock()

    def accept(self, observation, *, commit_audio=None):
        with self._lock:
            state = getattr(self.fsm, "_reliable_state", None)
            if state is not None and state.history.get(observation.identity.base) == observation:
                return ()
            candidate = deepcopy(self.fsm)
            snapshots = candidate._accept_reliable_observation(observation, self.limit)
            payloads = tuple(self.serializer(s) for s in snapshots)
            if len(self._outbox) + len(payloads) > self.limit * 4:
                raise ObservationError("outbox capacity exhausted; observation not committed")
            # No external side effects are allowed between candidate preparation
            # and this callback. commit_audio must be atomic/fail-before-mutation.
            if commit_audio is not None:
                commit_audio()
            self.fsm.__dict__.update(candidate.__dict__)
            self._outbox.extend(payloads)
            return payloads

    def accept_projected(self, result, *, identity, start_ms, end_ms,
                         support_start_ms, support_end_ms, turns=(), final=False,
                         provenance=None, text_spans=None):
        normalized = normalize_asr_result(
            result, coordinates=Coordinates.SESSION_ABSOLUTE,
            crop=CropBounds(result.crop_start_time_s, result.crop_end_time_s),
            provenance=provenance, text_spans=text_spans,
        )
        observation = Observation(identity, normalized, start_ms, end_ms,
                                  support_start_ms, support_end_ms, tuple(turns), final)
        return self.accept(observation)

    def accept_coordinator_event(self, event, **context):
        """Caller supplies original audio/content identity; timestamp_s is not an ID."""
        result = event.projected_result
        if result is None or getattr(event, "error", None):
            raise ObservationError("event has no successful completed projected result")
        if event.text != result.text:
            raise ObservationError("event/result text disagreement")
        return self.accept_projected(result, **context)

    def flush(self):
        with self._lock:
            candidate = deepcopy(self.fsm)
            snapshots = candidate._flush_reliable_observations()
            payloads = tuple(self.serializer(s) for s in snapshots)
            if len(self._outbox) + len(payloads) > self.limit * 4:
                raise ObservationError("outbox capacity exhausted")
            self.fsm.__dict__.update(candidate.__dict__)
            self._outbox.extend(payloads)
            return payloads

    def deliver(self, callback):
        with self._lock:
            while self._outbox:
                callback(self._outbox[0])
                self._outbox.popleft()

    @property
    def pending_output(self):
        with self._lock:
            return tuple(self._outbox)

    def _acknowledge(self, payload):
        """Single-consumer async binding acknowledges only after its sink succeeds."""
        with self._lock:
            if not self._outbox or self._outbox[0] is not payload:
                raise ObservationError("outbox acknowledgement does not match its head")
            self._outbox.popleft()

    def _finalize_content(self, key):
        """Caller must prove producer revision closure; FSM still owns lifecycle."""
        with self._lock:
            candidate = deepcopy(self.fsm)
            snapshots = candidate._finalize_reliable_content(key, self.limit)
            payloads = tuple(self.serializer(s) for s in snapshots)
            if len(self._outbox) + len(payloads) > self.limit*4:
                raise ObservationError("outbox capacity exhausted; finalization not committed")
            self.fsm.__dict__.update(candidate.__dict__)
            self._outbox.extend(payloads)
            return payloads

    def _retire_closed(self, through):
        with self._lock:
            if self._outbox:
                raise ObservationError("delivery must be acknowledged before retirement")
            state = getattr(self.fsm, "_reliable_state", None)
            if state is None:
                return
            units = [(key, unit) for key, unit in state.contents.items() if key <= through]
            if any(not all(s.is_final for s in unit.snapshots) for _, unit in units):
                raise ObservationError("cannot retire active revision-eligible content")
            for key, _ in units:
                del state.contents[key]
                state.retired_content = max(state.retired_content, key)
            for key, item in list(state.history.items()):
                if item.identity.unit <= through:
                    del state.history[key]
                    state.retired_order = max(state.retired_order, item.identity.order)


class CompletedSegmentBridge:
    """Internal async binding for actual completed ASR/projector results.

    Calls the existing diarizer once per acquired observation, caching its turns
    across serializer failure. No ASR inference, model/scheduling changes or
    imports from the external source checkout. Use one bridge per session.
    """

    def __init__(self, router, diarizer):
        self.router = router
        self.diarizer = diarizer
        self._acquired = {}
        self._epoch = -1
        self._poisoned_epoch = None
        self._lock = asyncio.Lock()

    async def accept_completed(self, segment, projected, identity, *, final=False,
                               provenance=None, text_spans=None):
        from meeting_audio.application.vad_handoff_bridge import speech_segment_to_audio_slice

        async with self._lock:
            if getattr(segment, "segment_id", None) != projected.segment_id:
                raise ObservationError("segment/result ID mismatch")
            if (segment.crop_start_time_s, segment.crop_end_time_s) != (
                projected.crop_start_time_s, projected.crop_end_time_s
            ):
                raise ObservationError("segment/projected crop mismatch")
            normalized = normalize_asr_result(
                projected, coordinates=Coordinates.SESSION_ABSOLUTE,
                crop=CropBounds(segment.crop_start_time_s, segment.crop_end_time_s),
                provenance=provenance, text_spans=text_spans,
            )
            # Validate content and metadata before any diarizer side effect.
            empty_turns = Observation(
                identity, normalized, round(segment.speech_start_time_s * 1000),
                round(segment.speech_end_time_s * 1000),
                round(segment.crop_start_time_s * 1000), round(segment.crop_end_time_s * 1000),
                (), final,
            )
            state = getattr(self.router.fsm, "_reliable_state", None)
            if self._poisoned_epoch is not None and identity.epoch <= self._poisoned_epoch:
                raise ObservationError("diarizer failed; explicit higher epoch required")
            if identity.session != self.router.fsm._meeting_id:
                raise ObservationError("session mismatch")
            if state is not None:
                prior = state.history.get(identity.base)
                if prior is not None and identity.revision < prior.identity.revision:
                    raise ObservationError("stale source revision before diarization")
                if prior is not None and identity.revision == prior.identity.revision:
                    if replace(prior, turns=()) != empty_turns:
                        raise ObservationError("conflicting retry before diarization")
                    return self.router.accept(prior)
                if identity.epoch <= state.closed_epoch or (
                    prior is None and identity.order <= state.last_order
                ):
                    raise ObservationError("stale or closed observation")
            acquired = self._acquired.get(identity)
            if acquired is not None:
                if replace(acquired, turns=()) != empty_turns:
                    raise ObservationError("conflicting acquisition retry")
            else:
                if self._acquired:
                    raise ObservationError("retry pending acquisition before accepting another observation")
                deepcopy(self.router.fsm)._accept_reliable_observation(empty_turns, self.router.limit)
                if len(self._acquired) >= self.router.limit:
                    raise ObservationError("uncommitted acquisition capacity exhausted")
                if identity.epoch < self._epoch:
                    raise ObservationError("stale acquisition epoch")
                if identity.epoch > self._epoch:
                    try:
                        self.diarizer.reset_session()
                    except BaseException:
                        self._poisoned_epoch = identity.epoch
                        raise
                    self._epoch = identity.epoch
                audio_slice = speech_segment_to_audio_slice(segment, expected_sample_rate=None)
                try:
                    turns = tuple(await self.diarizer.diarize_turns(audio_slice))
                    acquired = replace(empty_turns, turns=turns)
                except BaseException:
                    # Ports do not expose rollback. Never retry potentially mutated
                    # diarizer state in the same epoch (also covers cancellation).
                    self._poisoned_epoch = identity.epoch
                    raise
                self._acquired[identity] = acquired
            output = self.router.accept(acquired)
            del self._acquired[identity]
            return output

    async def flush(self):
        async with self._lock:
            if self._acquired:
                raise ObservationError("retry uncommitted acquisitions before flush")
            return self.router.flush()

    async def reset(self):
        """Close old epoch; retain output, IDs and ledger. New input needs a higher epoch."""
        output = await self.flush()
        return output
