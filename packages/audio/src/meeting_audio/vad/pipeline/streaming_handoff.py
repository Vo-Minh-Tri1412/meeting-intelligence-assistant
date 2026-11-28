"""
VAD/pipeline/streaming_handoff.py

Streaming audio handoff buffer bridging VADIngestAdapter and meeting_audio.asr.
Maintains a bounded sliding audio buffer so that finalized SpeechSpans
are automatically paired with exact pre-roll and post-roll audio to emit
SpeechSegmentAudio instances in real time.
"""
from __future__ import annotations

import math
from typing import Any, List, Optional

import numpy as np

from meeting_audio.vad.pipeline.asr_contracts import (
    SpeechSegmentAudio,
    _as_normalized_float32,
    _validate_padding_ms,
)
from meeting_audio.vad.pipeline.contracts import VADSegment, validate_sample_rate
from meeting_audio.vad.pipeline.ingest import SpeechSpan, VADIngestAdapter


class StreamingAudioHandoffBuffer:
    """
    Chronological streaming audio buffer that coordinates with VADIngestAdapter
    to emit SpeechSegmentAudio instances as soon as sufficient post-roll is buffered.

    Lifecycle:
        buffer = StreamingAudioHandoffBuffer(sample_rate=16000, pre_roll_ms=80.0, post_roll_ms=80.0)
        for chunk in stream:
            ready_segments = buffer.feed(chunk)
            for seg in ready_segments:
                # Dispatch to offline ASR
        final_segments = buffer.flush()
    """

    def __init__(
        self,
        sample_rate: int = 16000,
        pre_roll_ms: float = 80.0,
        post_roll_ms: float = 80.0,
        adapter: Optional[VADIngestAdapter] = None,
        max_history_seconds: float = 10.0,
        *,
        retain_emitted_history: bool = True,
        **adapter_kwargs: Any,
    ) -> None:
        self._sample_rate = validate_sample_rate(sample_rate)
        self._pre_roll_ms = _validate_padding_ms(pre_roll_ms, "pre_roll_ms")
        self._post_roll_ms = _validate_padding_ms(post_roll_ms, "post_roll_ms")
        self._pre_samples = int(round(self._pre_roll_ms * 1e-3 * self._sample_rate))
        self._post_samples = int(round(self._post_roll_ms * 1e-3 * self._sample_rate))

        if adapter is not None:
            if adapter_kwargs:
                raise TypeError("Pass either a pre-built adapter or adapter kwargs, not both.")
            if adapter.sample_rate != self._sample_rate:
                raise ValueError(
                    f"adapter.sample_rate={adapter.sample_rate} != buffer sample_rate={self._sample_rate}."
                )
            self._adapter = adapter
        else:
            self._adapter = VADIngestAdapter(sample_rate=self._sample_rate, **adapter_kwargs)

        if isinstance(max_history_seconds, bool) or not isinstance(
            max_history_seconds, (int, float, np.integer, np.floating)
        ):
            raise TypeError("max_history_seconds must be a real number.")
        mhs = float(max_history_seconds)
        if not math.isfinite(mhs) or mhs < 1.0:
            raise ValueError(f"max_history_seconds must be >= 1.0, got {mhs}.")
        self._max_history_seconds = mhs
        self._max_history_samples = int(round(self._max_history_seconds * self._sample_rate))
        self._retain_emitted_history = retain_emitted_history

        self.reset()

    # ------------------------------------------------------------------ properties
    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def pre_roll_ms(self) -> float:
        return self._pre_roll_ms

    @property
    def post_roll_ms(self) -> float:
        return self._post_roll_ms

    @property
    def next_sample_index(self) -> int:
        """Absolute sample index the next feed() must begin at."""
        return self._adapter.next_sample_index

    @property
    def samples_processed(self) -> int:
        return self._adapter.samples_processed

    @property
    def is_flushed(self) -> bool:
        return self._adapter.is_flushed

    @property
    def pending_span_count(self) -> int:
        """Number of spans waiting for post-roll audio."""
        return len(self._pending_spans)

    @property
    def emitted_segment_count(self) -> int:
        """Total SpeechSegmentAudio instances emitted in current session."""
        return self._next_segment_id

    # ------------------------------------------------------------------ lifecycle
    def reset(self) -> None:
        """Reset internal buffer, adapter, and counters to start a clean stream."""
        self._adapter.reset()
        self._buffer_chunks: List[np.ndarray] = []
        self._buffer_start_index: int = 0
        self._buffer_end_index: int = 0
        self._pending_spans: List[SpeechSpan] = []
        self._emitted_segments: List[SpeechSegmentAudio] = []
        self._next_segment_id: int = 0

    def feed(
        self,
        samples: np.ndarray,
        first_sample_index: Optional[int] = None,
    ) -> List[SpeechSegmentAudio]:
        """
        Feed audio chunk into VAD and sliding buffer.
        Returns newly ready SpeechSegmentAudio instances whose post-roll is now fully buffered.
        """
        if self.is_flushed:
            raise RuntimeError("Handoff buffer is flushed; call reset() to start a new stream.")

        if first_sample_index is None:
            first_sample_index = self._adapter.next_sample_index

        audio = _as_normalized_float32(samples)
        if len(audio) == 0:
            return []

        # Validate continuity via adapter
        new_spans = self._adapter.feed(audio, first_sample_index=first_sample_index)

        # Append to buffer
        self._buffer_chunks.append(audio)
        self._buffer_end_index += len(audio)

        # Queue new spans
        self._pending_spans.extend(new_spans)

        # Harvest ready segments
        ready = self._harvest_ready_segments(is_flushing=False)
        self._prune_history()
        return ready

    def flush(self) -> List[SpeechSegmentAudio]:
        """
        Finalize stream at EOF.
        Flushes adapter, forces all remaining pending spans to emit SpeechSegmentAudio
        (clipping post-roll at the real stream boundary), and marks is_last on the final segment.
        """
        tail_spans = self._adapter.flush()
        self._pending_spans.extend(tail_spans)

        ready = self._harvest_ready_segments(is_flushing=True)
        if ready and self._emitted_segments:
            # Mark is_last on the final segment
            last_seg = self._emitted_segments[-1]
            if not last_seg.is_last:
                updated_last = SpeechSegmentAudio(
                    segment_id=last_seg.segment_id,
                    segment=last_seg.segment,
                    crop_start_sample=last_seg.crop_start_sample,
                    crop_end_sample=last_seg.crop_end_sample,
                    crop_start_time_s=last_seg.crop_start_time_s,
                    crop_end_time_s=last_seg.crop_end_time_s,
                    sample_rate=last_seg.sample_rate,
                    waveform=last_seg.waveform,
                    is_last=True,
                )
                self._emitted_segments[-1] = updated_last
                # Replace in ready list if present
                for idx, r in enumerate(ready):
                    if r.segment_id == last_seg.segment_id:
                        ready[idx] = updated_last

        self._prune_history()
        return ready

    def resync(self, first_sample_index: int) -> List[SpeechSegmentAudio]:
        """
        Acknowledge an upstream sample discontinuity and resync at first_sample_index.
        Flushes pending speech from the old epoch and restarts the buffer at first_sample_index.
        """
        flushed = self.flush()
        self._adapter.resync(first_sample_index)
        self._buffer_chunks.clear()
        self._buffer_start_index = first_sample_index
        self._buffer_end_index = first_sample_index
        self._pending_spans.clear()
        return flushed

    # ------------------------------------------------------------------ internals
    def _harvest_ready_segments(self, is_flushing: bool) -> List[SpeechSegmentAudio]:
        """Extract SpeechSegmentAudio for spans whose post-roll is ready or when flushing."""
        ready_segments: List[SpeechSegmentAudio] = []
        remaining_spans: List[SpeechSpan] = []

        for span in self._pending_spans:
            needed_end = span.end_sample + self._post_samples
            if is_flushing or (self._buffer_end_index >= needed_end):
                seg = self._build_speech_segment_audio(span, is_flushing=is_flushing)
                ready_segments.append(seg)
                if self._retain_emitted_history:
                    self._emitted_segments.append(seg)
                else:
                    self._emitted_segments[:] = [seg]  # EOF only needs the latest emitted crop.
                self._next_segment_id += 1
            else:
                remaining_spans.append(span)

        self._pending_spans = remaining_spans
        return ready_segments

    def _build_speech_segment_audio(
        self,
        span: SpeechSpan,
        is_flushing: bool,
    ) -> SpeechSegmentAudio:
        """Crop the buffered waveform and instantiate a SpeechSegmentAudio contract."""
        sr = self._sample_rate
        crop_start = max(0, span.start_sample - self._pre_samples)
        crop_end = span.end_sample + self._post_samples
        if is_flushing:
            crop_end = min(self._buffer_end_index, crop_end)
        else:
            crop_end = min(self._buffer_end_index, crop_end)

        waveform = self._get_audio_slice(crop_start, crop_end)
        seg = VADSegment(
            start_time_s=span.start_sample / sr,
            end_time_s=span.end_sample / sr,
        )

        return SpeechSegmentAudio(
            segment_id=self._next_segment_id,
            segment=seg,
            crop_start_sample=crop_start,
            crop_end_sample=crop_end,
            crop_start_time_s=float(crop_start / sr),
            crop_end_time_s=float(crop_end / sr),
            sample_rate=sr,
            waveform=waveform,
            is_last=False,
        )

    def get_audio_slice(self, start_sample: int, end_sample: int) -> np.ndarray:
        """Extract contiguous slice [start_sample, end_sample) from the sliding buffer."""
        return self._get_audio_slice(start_sample, end_sample)

    def _get_audio_slice(self, crop_start: int, crop_end: int) -> np.ndarray:
        """Extract contiguous slice [crop_start, crop_end) across stored chunks."""
        if crop_start < self._buffer_start_index:
            raise RuntimeError(
                f"Requested audio slice crop_start={crop_start} has already been pruned "
                f"(buffer_start_index={self._buffer_start_index}). Increase max_history_seconds."
            )
        if crop_end > self._buffer_end_index:
            raise RuntimeError(
                f"Requested audio slice crop_end={crop_end} exceeds buffer_end_index={self._buffer_end_index}."
            )
        if crop_end <= crop_start:
            return np.empty(0, dtype=np.float32)

        parts: List[np.ndarray] = []
        curr = self._buffer_start_index
        for chunk in self._buffer_chunks:
            c_len = len(chunk)
            c_end = curr + c_len
            if c_end > crop_start and curr < crop_end:
                s = max(0, crop_start - curr)
                e = min(c_len, crop_end - curr)
                parts.append(chunk[s:e])
            curr = c_end

        if not parts:
            return np.empty(0, dtype=np.float32)
        if len(parts) == 1:
            return np.ascontiguousarray(parts[0], dtype=np.float32)
        return np.ascontiguousarray(np.concatenate(parts), dtype=np.float32)

    def _prune_history(self) -> None:
        """Drop older chunks from the front of the buffer when no longer needed."""
        if not self._buffer_chunks:
            return

        needed_samples: List[int] = []
        if self._pending_spans:
            needed_samples.extend(s.start_sample - self._pre_samples for s in self._pending_spans)

        # Inspect underlying VAD state machine for active speech/onset frames
        session = getattr(self._adapter, "_session", None)
        sm = getattr(session, "_sm", None)
        if sm is not None:
            hop_s = float(getattr(sm, "hop_seconds", 0.005))
            for attr in ("_cand_start", "_active_start"):
                val = getattr(sm, attr, None)
                if val is not None:
                    needed_samples.append(int(round(float(val) * hop_s * self._sample_rate)) - self._pre_samples)
            p_seg = getattr(sm, "_pending_seg", None)
            if p_seg is not None and isinstance(p_seg, tuple) and len(p_seg) >= 1:
                needed_samples.append(int(round(float(p_seg[0]) * hop_s * self._sample_rate)) - self._pre_samples)

        if needed_samples:
            earliest_needed = max(0, min(needed_samples))
        else:
            earliest_needed = self._buffer_end_index

        # Retain at least max_history_samples before current write position unless needed by active speech
        safe_horizon = max(0, self._buffer_end_index - self._max_history_samples)
        cutoff = min(earliest_needed, safe_horizon)

        # Drop chunks that end before cutoff
        while self._buffer_chunks:
            first_len = len(self._buffer_chunks[0])
            first_end = self._buffer_start_index + first_len
            if first_end <= cutoff:
                self._buffer_chunks.pop(0)
                self._buffer_start_index = first_end
            else:
                break
