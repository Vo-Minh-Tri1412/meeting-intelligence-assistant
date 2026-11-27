"""Committed-PCM worker for live S02 recognition and Shadow QA."""

from __future__ import annotations

import json
import sys
import time
from collections import deque

import numpy as np

from meeting_audio.asr.audio_utils import DEFAULT_OFFLINE_MIN_DURATION_S
from meeting_audio.asr.backends.sherpa_offline import SherpaZipformerOfflineBackend
from meeting_audio.asr.config import CanonicalASRConfig
from meeting_audio.asr.contracts import ASRRequest
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio
from meeting_audio.vad.pipeline.contracts import VADSegment
from meeting_audio.vad.pipeline.ingest import SpeechSpan, VADIngestAdapter

from .multitrack_stream import CommittedSourceTrack

RATE = 16000
STEP = RATE // 50
PADDING = 4 * STEP
CUT_SEARCH = RATE // 2


class AdaptiveCropSegmenter:
    """Use VAD endpoints and partition long spans without resetting VAD."""

    def __init__(self, max_seconds: int):
        if max_seconds not in (8, 10):
            raise ValueError("Shadow crop maximum must be 8 or 10 seconds")
        self.maximum = max_seconds * RATE
        self.vad = VADIngestAdapter(sample_rate=RATE)
        self.history = bytearray()
        self.history_start = 0
        self.handed_off = 0
        self.retired_before = 0
        self.pending = deque()
        self.remainder = np.empty(0, dtype=np.float32)
        self.finalized = 0

    @property
    def buffered_samples(self) -> int:
        return len(self.history) // 4 + len(self.remainder)

    def _audio(self, start: int, end: int) -> np.ndarray:
        if not self.history_start <= start < end <= self.vad.next_sample_index:
            raise ValueError("Shadow crop exceeds retained committed PCM")
        left = (start - self.history_start) * 4
        right = (end - self.history_start) * 4
        return np.frombuffer(self.history[left:right], dtype=np.float32)

    def _choose_split(self, start: int, limit: int | None = None) -> int:
        limit = start + self.maximum if limit is None else limit
        # Compare 20 ms blocks ending within the last half second. Break
        # equal-energy ties toward the cap to avoid early cuts on flat audio.
        audio = self._audio(limit - CUT_SEARCH, limit).reshape(-1, STEP)
        energy = np.einsum("ij,ij->i", audio, audio)
        return limit - int(np.argmin(energy[::-1])) * STEP

    def _emit(self, onset: int, end: int, boundary: str) -> SpeechSegmentAudio | None:
        start = max(onset, self.handed_off)
        if end <= start:
            return None
        left = max(self.history_start, start - PADDING) if start == onset else start
        right = min(self.vad.next_sample_index, end + PADDING) if boundary != "FORCED" else end
        return self._build_crop(start, end, left, right, boundary)

    def _build_crop(self, start, end, left, right, boundary):
        crop = SpeechSegmentAudio(
            segment_id=start,
            segment=VADSegment(start / RATE, end / RATE),
            crop_start_sample=left,
            crop_end_sample=right,
            crop_start_time_s=left / RATE,
            crop_end_time_s=right / RATE,
            sample_rate=RATE,
            waveform=self._audio(left, right),
        )
        self.handed_off = end
        self.retired_before = end if boundary in ("FORCED", "ANALYZE") else end - PADDING
        return crop

    def _ready(self, eof: bool):
        active, frontier = self.vad.speech_frontier()
        received = self.vad.next_sample_index
        while self.pending:
            span = self.pending[0]
            while span.end_sample - max(span.start_sample, self.handed_off) > self.maximum:
                yield self._emit(span.start_sample, self._choose_split(max(span.start_sample, self.handed_off)),
                                 "FORCED"), "FORCED"
            if not eof and span.end_sample + PADDING > received:
                frontier = min(frontier, span.start_sample)
                break
            self.pending.popleft()
            reason = "EOF" if eof and span.end_sample + PADDING > received else "NATURAL"
            crop = self._emit(span.start_sample, span.end_sample, reason)
            if crop is not None:
                yield crop, reason
        if not self.pending and not eof and active is not None:
            start = max(active, self.handed_off)
            if received - start >= self.maximum:
                yield self._emit(active, self._choose_split(start), "FORCED"), "FORCED"
        self.finalized = received if eof else max(self.handed_off, frontier)
        cutoff = received if eof else max(self.history_start, self.retired_before, frontier - PADDING)
        del self.history[:(cutoff - self.history_start) * 4]
        self.history_start = cutoff
        if self.buffered_samples > self.maximum + RATE:
            raise ValueError("Shadow crop retention bound exceeded")

    def consume(self, audio: np.ndarray, *, eof: bool = False):
        # A fixed feed grid keeps force decisions independent of packet sizes.
        data = np.concatenate((self.remainder, audio)) if len(self.remainder) else audio
        stop = len(data) if eof else len(data) // STEP * STEP
        self.remainder = data[stop:].copy()
        for offset in range(0, stop, STEP):
            block = data[offset:min(offset + STEP, stop)]
            index = self.vad.next_sample_index
            self.history.extend(block.tobytes())
            self.pending.extend(self.vad.feed(block, index))
            # At EOF let VAD resolve the last subframe before any forced cut.
            if eof and offset + STEP >= stop:
                break
            yield from self._ready(False)
        if eof:
            self.pending.extend(self.vad.flush())
            yield from self._ready(True)


class MergedCropSegmenter(AdaptiveCropSegmenter):
    """Plan joined VAD spans with bounded lookahead, then decode each waveform offline."""

    def __init__(self, max_seconds: int, merge_gap_ms: int):
        super().__init__(max_seconds)
        self.gap = RATE * merge_gap_ms // 1000

    def _left(self, start: int) -> int:
        return max(self.history_start, start - PADDING)

    def _emit_group(self, start: int, end: int, boundary: str):
        left = self._left(start)
        right = end if boundary in ("FORCED", "ANALYZE") else min(self.vad.next_sample_index, end + PADDING)
        right = min(right, left + self.maximum)
        if end > right:
            raise ValueError("Merged shadow crop exceeds model input cap")
        return self._build_crop(start, end, left, right, boundary), boundary

    def _forced_end(self, start: int) -> int:
        limit = self._left(start) + self.maximum
        return self._choose_split(start, limit)

    def _partition(self, spans, received):
        # First minimize calls, then favor more acoustic context per voiced sample.
        best = {len(spans): (0, 0, [])}
        for i in range(len(spans) - 1, -1, -1):
            choices = []
            voiced = 0
            left = self._left(spans[i].start_sample)
            for j in range(i, len(spans)):
                span = spans[j]
                right = min(received, span.end_sample + PADDING)
                if j > i and right - left > self.maximum:
                    break
                if span.end_sample - left > self.maximum:
                    break
                voiced += span.end_sample - span.start_sample
                calls, score, rest = best[j + 1]
                choices.append((calls + 1, score - voiced * (min(right, left + self.maximum) - left),
                                [(spans[i].start_sample, span.end_sample), *rest]))
            best[i] = min(choices)
        return best[0][2]

    def _ready(self, eof: bool, *, analyze_cut: bool = False):
        active, frontier = self.vad.speech_frontier()
        received = self.vad.next_sample_index
        while self.pending:
            first = self.pending[0]
            if first.end_sample <= self.handed_off:
                self.pending.popleft()
                continue
            start = max(first.start_sample, self.handed_off)
            if first.end_sample > self._left(start) + self.maximum:
                yield self._emit_group(start, self._forced_end(start), "FORCED")
                continue
            spans = [SpeechSpan(start, first.end_sample)]
            for span in list(self.pending)[1:]:
                if span.start_sample - spans[-1].end_sample > self.gap:
                    break
                if span.end_sample > self._left(span.start_sample) + self.maximum:
                    break
                spans.append(span)
            # Keep a linked run until a real pause, or bound lookahead on rapid speech.
            last = spans[-1].end_sample
            closed = len(spans) < len(self.pending) or frontier > last + self.gap
            if not eof and not analyze_cut and (received < last + PADDING or
                            (not closed and received - start < 2 * self.maximum)):
                frontier = min(frontier, start)
                break
            for _ in spans:
                self.pending.popleft()
            for left, right in self._partition(spans, received):
                reason = "ANALYZE" if analyze_cut else "EOF" if eof and right + PADDING > received else "NATURAL"
                yield self._emit_group(left, right, reason)
        if not self.pending and not eof and active is not None:
            start = max(active, self.handed_off)
            limit = self._left(start) + self.maximum
            if received >= limit:
                yield self._emit_group(start, self._forced_end(start), "FORCED")
            elif analyze_cut and received - self._left(start) >= DEFAULT_OFFLINE_MIN_DURATION_S * RATE:
                yield self._emit_group(start, received, "ANALYZE")
        self.finalized = received if eof else max(self.handed_off, frontier)
        cutoff = received if eof else max(self.history_start, self.retired_before, frontier - PADDING)
        del self.history[:(cutoff - self.history_start) * 4]
        self.history_start = cutoff
        if self.buffered_samples > 2 * self.maximum + RATE:
            raise ValueError("Merged shadow crop retention bound exceeded")

    def consume(self, audio: np.ndarray, *, eof: bool = False, analyze_cut: bool = False):
        yield from super().consume(audio, eof=eof)
        if analyze_cut and not eof:
            yield from self._ready(False, analyze_cut=True)


class ShadowTrack(CommittedSourceTrack):
    def __init__(self, backend, message):
        super().__init__(message)
        self.backend = backend
        cap = message["max_seconds"]
        merge_gap = message.get("merge_gap_ms")
        self.crops = MergedCropSegmenter(cap, merge_gap) if merge_gap else AdaptiveCropSegmenter(cap)

    def source_index(self, sample: int) -> int:
        return self.origin + min(self.source_cursor, (sample * self.rate + RATE // 2) // RATE)

    def process(self, message):
        audio, *_ = self.read_audio(message)
        rows = []
        kwargs = {"eof": message["eof"]}
        if isinstance(self.crops, MergedCropSegmenter):
            kwargs["analyze_cut"] = message.get("analyze_cut", False)
        for crop, boundary in self.crops.consume(audio, **kwargs):
            start = self.source_index(round(crop.segment.start_time_s * RATE))
            end = self.source_index(round(crop.segment.end_time_s * RATE))
            ready = time.time_ns() / 1e6
            result = self.backend.transcribe(ASRRequest(crop))
            done = time.time_ns() / 1e6
            rows.append(dict(
                key=f"{start}-{end}", revision=1, status="FINAL", text=result.text,
                source_sample_start=start, source_sample_end=end,
                context_sample_start=self.source_index(crop.crop_start_sample),
                context_sample_end=self.source_index(crop.crop_end_sample),
                boundary=boundary, crop_ready_at_ms=ready, inference_start_at_ms=ready,
                inference_end_at_ms=done,
            ))
        return dict(
            rows=rows, processed=self.source_index(self.crops.vad.next_sample_index),
            finalized=self.source_index(self.crops.finalized), buffered_samples=self.crops.buffered_samples,
        )


def main():
    try:
        backend = SherpaZipformerOfflineBackend(CanonicalASRConfig().s02_config)
    except Exception as exc:
        print(json.dumps({"error": f"S02 startup failed: {type(exc).__name__}: {str(exc)[:180]}"}), flush=True)
        return
    tracks = {}
    try:
        for line in sys.stdin:
            message = json.loads(line)
            if message.get("warm"):
                print(json.dumps({"warmed": True, "python_executable": sys.executable}), flush=True)
                continue
            track_id = message["track_id"]
            try:
                previous_rows = []
                if message.get("gap_before") and track_id in tracks:
                    previous = tracks.pop(track_id)
                    try:
                        finish = dict(message, eof=True, first=previous.origin + previous.source_cursor)
                        previous_rows = previous.process(finish)["rows"]
                    finally:
                        previous.close_source()
                if track_id not in tracks:
                    tracks[track_id] = ShadowTrack(backend, message)
                response = tracks[track_id].process(message)
                response["rows"] = previous_rows + response["rows"]
                if message["eof"]:
                    tracks.pop(track_id).close_source()
            except Exception as exc:
                failed = tracks.pop(track_id, None)
                if failed is not None:
                    failed.close_source()
                response = {"error": f"{type(exc).__name__}: {str(exc)[:180]}"}
            print(json.dumps(response), flush=True)
    finally:
        for track in tracks.values():
            track.close_source()
        backend.close()


if __name__ == "__main__":
    main()
