"""Canonical streaming, ring-buffer, VAD/ASR handoff, and audio adapter torture tests.

Inspired by:
- PortAudio (`pa_ringbuffer`) prime-sized wraparound & multi-threaded producer-consumer tests
- WebRTC AudioProcessing burst overrun & sliding-window timeline synchronization tests
- Quân's `VADIngestAdapter` / `SegmentAudioHandoff` / `WaveformBuffer` boundary contracts
"""

from __future__ import annotations

import threading
import time
import warnings
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pytest

from meeting_audio import (
    AudioDataUnavailableError,
    AudioSlice,
    AudioWindowNotReadyError,
    BufferUnderrunError,
    FinalizedSpeechInterval,
    PcmStreamAudioSource,
    PipelineConfig,
    RingBuffer,
    RingBufferVADCoordinator,
    SegmentAudioHandoff,
    SlidingWindowSlicer,
    WaveformBuffer,
    WavFileAudioSource,
    make_speech_segment_audio,
    speech_segment_to_audio_slice,
)

# ============================================================================
# 1. PortAudio-style Prime-Sized Chunk Wraparound Torture
# ============================================================================


class TestPortAudioPrimeChunkWraparoundTorture:
    """PortAudio (`pa_ringbuffer`) canonical prime-length wraparound torture tests."""

    PRIME_CHUNKS = (1, 3, 7, 13, 29, 97)
    RING_CAPACITY = 101  # Prime capacity to force unaligned wraparound on every cycle

    def test_prime_chunks_across_50_plus_wraparound_cycles(self) -> None:
        """Write and read prime-sized chunks (1, 3, 7, 13, 29, 97) into RingBuffer(capacity=101)
        across >50 full wraparound cycles, verifying exact monotonic sample fidelity.
        """
        buf = RingBuffer(capacity=self.RING_CAPACITY, sample_rate=16_000)
        # Need > 50 wraparound cycles: 55 * 101 = 5555 samples minimum.
        target_samples = 6_500
        write_cursor = 0
        read_cursor = 0
        write_step = 0
        read_step = 0

        while read_cursor < target_samples:
            # Write as many prime-sized chunks as fit without overflowing
            while write_cursor < target_samples:
                w_size = self.PRIME_CHUNKS[write_step % len(self.PRIME_CHUNKS)]
                if buf.available_samples + w_size > buf.capacity:
                    break
                chunk = np.arange(write_cursor, write_cursor + w_size, dtype=np.float32)
                dropped = buf.write(chunk)
                assert dropped == 0
                write_cursor += w_size
                write_step += 1

            # Read prime-sized chunks (or remainder at the very end)
            r_size = self.PRIME_CHUNKS[(read_step + 2) % len(self.PRIME_CHUNKS)]
            if write_cursor >= target_samples and buf.available_samples < r_size:
                r_size = buf.available_samples
            if buf.available_samples >= r_size and r_size > 0:
                peeked = buf.peek(r_size)
                consumed = buf.read(r_size, advance=True)
                expected = np.arange(read_cursor, read_cursor + r_size, dtype=np.float32)
                np.testing.assert_array_equal(peeked, expected)
                np.testing.assert_array_equal(consumed, expected)
                read_cursor += r_size
                read_step += 1

        wrap_cycles = buf.write_pointer / self.RING_CAPACITY
        assert wrap_cycles >= 50.0
        assert buf.write_pointer == write_cursor
        assert buf.read_pointer == read_cursor
        assert buf.available_samples == 0

    def test_prime_peek_with_prime_offsets_and_advance_read_torture(self) -> None:
        """Verify non-destructive peek with prime offsets + advance_read across 50+ wraparounds."""
        buf = RingBuffer(capacity=self.RING_CAPACITY, sample_rate=16_000)
        total_samples = 5_500
        written = 0
        consumed = 0
        step = 0

        while consumed < total_samples:
            w_chunk = self.PRIME_CHUNKS[step % len(self.PRIME_CHUNKS)]
            if written < total_samples and buf.available_samples + w_chunk <= buf.capacity:
                buf.write(np.arange(written, written + w_chunk, dtype=np.float32))
                written += w_chunk

            avail = buf.available_samples
            if avail > 0:
                offset = min(self.PRIME_CHUNKS[(step + 1) % len(self.PRIME_CHUNKS)], avail - 1)
                peek_len = min(self.PRIME_CHUNKS[(step + 3) % len(self.PRIME_CHUNKS)], avail - offset)
                peeked = buf.peek(peek_len, offset=offset)
                expected_peek = np.arange(
                    consumed + offset, consumed + offset + peek_len, dtype=np.float32
                )
                np.testing.assert_array_equal(peeked, expected_peek)

                adv = min(self.PRIME_CHUNKS[(step + 4) % len(self.PRIME_CHUNKS)], avail)
                non_adv = buf.read(adv, advance=False)
                np.testing.assert_array_equal(
                    non_adv, np.arange(consumed, consumed + adv, dtype=np.float32)
                )
                buf.advance_read(adv)
                consumed += adv

            step += 1

        assert buf.write_pointer >= 50 * self.RING_CAPACITY
        assert buf.available_samples == 0


# ============================================================================
# 2. Multi-Threaded Producer-Consumer Stress Tests
# ============================================================================


class TestMultiThreadedProducerConsumerStress:
    """Concurrent producer-consumer stress tests using threading.Thread."""

    def test_lossless_concurrent_producer_consumer_zero_corruption(self) -> None:
        """Producer and consumer run concurrently across 40,000 samples through a small
        prime-capacity RingBuffer(capacity=257) without overflow, verifying zero corruption.
        """
        capacity = 257
        total_samples = 40_000
        prime_sizes = (1, 3, 7, 13, 29, 53, 97)
        buf = RingBuffer(capacity=capacity, sample_rate=16_000)

        producer_done = threading.Event()
        errors: list[BaseException] = []
        read_chunks: list[np.ndarray] = []

        def producer() -> None:
            try:
                cursor = 0
                idx = 0
                while cursor < total_samples:
                    n = min(prime_sizes[idx % len(prime_sizes)], total_samples - cursor)
                    # Spin-yield if writing would overflow capacity (lossless backpressure)
                    while buf.available_samples + n > capacity:
                        time.sleep(0.0001)
                    chunk = np.arange(cursor, cursor + n, dtype=np.float32)
                    dropped = buf.write(chunk)
                    if dropped != 0:
                        raise AssertionError(f"Unexpected dropped samples: {dropped}")
                    cursor += n
                    idx += 1
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)
            finally:
                producer_done.set()

        def consumer() -> None:
            try:
                idx = 0
                while not producer_done.is_set() or buf.available_samples > 0:
                    avail = buf.available_samples
                    if avail == 0:
                        time.sleep(0.0001)
                        continue
                    n = min(prime_sizes[(idx + 3) % len(prime_sizes)], avail)
                    peeked = buf.peek(n)
                    data = buf.read(n, advance=True)
                    np.testing.assert_array_equal(peeked, data)
                    read_chunks.append(data)
                    idx += 1
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        t_prod = threading.Thread(target=producer, name="ring-producer")
        t_cons = threading.Thread(target=consumer, name="ring-consumer")
        t_prod.start()
        t_cons.start()
        t_prod.join(timeout=15.0)
        t_cons.join(timeout=15.0)

        assert not t_prod.is_alive(), "Producer thread deadlocked"
        assert not t_cons.is_alive(), "Consumer thread deadlocked"
        assert errors == []

        reconstructed = np.concatenate(read_chunks)
        expected = np.arange(total_samples, dtype=np.float32)
        np.testing.assert_array_equal(reconstructed, expected)
        assert buf.write_pointer == total_samples
        assert buf.read_pointer == total_samples
        assert buf.available_samples == 0

    def test_overrunning_concurrent_producer_consumer_invariants(self) -> None:
        """Concurrent producer overwhelms consumer on RingBuffer(capacity=127), triggering
        backpressure callbacks while consumer reads/drains. Verifies thread safety, zero torn
        reads, internal chunk contiguity, and exact sample accounting.
        """
        capacity = 127
        total_samples = 30_000
        prime_sizes = (5, 13, 29, 61, 97, 131)
        dropped_from_callback: list[int] = []
        cb_lock = threading.Lock()

        def on_bp(dropped: int) -> None:
            with cb_lock:
                dropped_from_callback.append(dropped)

        buf = RingBuffer(capacity=capacity, sample_rate=16_000, on_backpressure=on_bp)
        producer_done = threading.Event()
        errors: list[BaseException] = []
        consumed_chunks: list[np.ndarray] = []

        def producer() -> None:
            try:
                cursor = 0
                idx = 0
                while cursor < total_samples:
                    n = min(prime_sizes[idx % len(prime_sizes)], total_samples - cursor)
                    buf.write(np.arange(cursor, cursor + n, dtype=np.float32))
                    cursor += n
                    idx += 1
                    if idx % 16 == 0:
                        time.sleep(0.0001)
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)
            finally:
                producer_done.set()

        def consumer() -> None:
            try:
                idx = 0
                while not producer_done.is_set() or buf.available_samples > 0:
                    avail = buf.available_samples
                    if avail <= 0:
                        time.sleep(0.0001)
                        continue
                    n = min(prime_sizes[(idx + 2) % len(prime_sizes)], avail)
                    try:
                        chunk = buf.read(n, advance=True)
                    except BufferUnderrunError:
                        continue
                    if chunk.size > 1:
                        # Every single read must be internally contiguous [x, x+1, ..., x+k-1]
                        diffs = np.diff(chunk)
                        if not np.all(diffs == 1.0):
                            raise AssertionError(f"Torn/corrupted chunk detected: {chunk}")
                    consumed_chunks.append(chunk)
                    idx += 1
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        t_prod = threading.Thread(target=producer, name="overrun-producer")
        t_cons = threading.Thread(target=consumer, name="overrun-consumer")
        t_prod.start()
        t_cons.start()
        t_prod.join(timeout=15.0)
        t_cons.join(timeout=15.0)

        assert not t_prod.is_alive()
        assert not t_cons.is_alive()
        assert errors == []

        # Across consecutive reads, sample values must strictly increase
        all_read = np.concatenate(consumed_chunks) if consumed_chunks else np.empty(0, dtype=np.float32)
        if all_read.size > 1:
            assert np.all(np.diff(all_read) >= 1.0)

        total_dropped = sum(dropped_from_callback)
        assert total_dropped + all_read.size == total_samples
        assert buf.write_pointer == total_samples
        assert buf.read_pointer == total_samples


# ============================================================================
# 3. Burst Overrun & SlidingWindowSlicer + RingBufferVADCoordinator Resync
# ============================================================================


@dataclass(frozen=True)
class _RecordedSpan:
    start_sample: int
    end_sample: int
    epoch: int
    first_val: float
    last_val: float


class _StrictVADIngestSpy:
    """Strict VADIngestPort spy that enforces sample contiguity unless resync() is called."""

    def __init__(self) -> None:
        self.expected_sample: int | None = None
        self.epoch: int = 0
        self.resync_history: list[int] = []
        self.spans: list[_RecordedSpan] = []
        self.flushed_at_samples: list[int] = []

    def resync(self, next_first_sample_index: int) -> None:
        self.epoch += 1
        self.expected_sample = next_first_sample_index
        self.resync_history.append(next_first_sample_index)

    def feed(self, samples: np.ndarray, first_sample_index: int) -> list[_RecordedSpan]:
        if self.expected_sample is not None and first_sample_index != self.expected_sample:
            raise AssertionError(
                f"Unannounced discontinuity: expected {self.expected_sample}, got {first_sample_index}"
            )
        # Verify sample values match their exact absolute sample indices
        expected_vals = np.arange(
            first_sample_index, first_sample_index + samples.size, dtype=np.float32
        )
        np.testing.assert_array_equal(samples, expected_vals)

        self.expected_sample = first_sample_index + int(samples.size)
        span = _RecordedSpan(
            start_sample=first_sample_index,
            end_sample=first_sample_index + int(samples.size),
            epoch=self.epoch,
            first_val=float(samples[0]),
            last_val=float(samples[-1]),
        )
        self.spans.append(span)
        return [span]

    def flush(self) -> list[_RecordedSpan]:
        cursor = self.expected_sample or 0
        self.flushed_at_samples.append(cursor)
        flush_span = _RecordedSpan(
            start_sample=cursor,
            end_sample=cursor,
            epoch=self.epoch,
            first_val=-1.0,
            last_val=-1.0,
        )
        return [flush_span]


class TestBurstOverrunSlicerAndVADCoordinatorResync:
    """WebRTC-style burst overrun & resync torture for SlidingWindowSlicer and RingBufferVADCoordinator."""

    def test_sliding_window_slicer_consecutive_overruns_and_discontinuity_tracking(self) -> None:
        """Test consecutive overflows:
        1) n == capacity
        2) n > 2 * capacity
        3) unaligned wraparound overflow
        Verify start_ms, end_ms, consume_discontinuity(), peek_next_slice(), and drain_tail().
        """
        cfg = PipelineConfig(
            sample_rate=1_000,
            window_duration_s=2.0,      # 2000 samples
            stride_s=1.5,               # 1500 samples (overlap = 500 samples)
            ring_buffer_duration_s=3.0, # capacity = 3000 samples
        )
        buf = RingBuffer(capacity=cfg.ring_buffer_samples, sample_rate=cfg.sample_rate)
        slicer = SlidingWindowSlicer(ring_buffer=buf, config=cfg)

        # Phase 1: Write 2000 samples [0..2000), consume 1 slice -> read_pointer=1500, 500 unread
        buf.write(np.arange(0, 2_000, dtype=np.float32))
        assert slicer.consume_discontinuity() is False
        s0 = slicer.next_slices()
        assert len(s0) == 1
        assert (s0[0].start_ms, s0[0].end_ms) == (0, 2_000)
        assert buf.read_pointer == 1_500
        assert buf.available_samples == 500

        # Phase 2: Burst overflow #1 with n == capacity (3000 samples: [2000..5000))
        # 500 unread + 3000 new = 3500 -> drops 500 -> read_pointer jumps from 1500 to 2000
        dropped_1 = buf.write(np.arange(2_000, 5_000, dtype=np.float32))
        assert dropped_1 == 500
        assert buf.read_pointer == 2_000

        # Without ending the discontinuity, Burst overflow #2 with n > 2 * capacity (7200 samples: [5000..12200))
        # 3000 unread + 7200 new = 10200 -> drops 7200 -> read_pointer jumps from 2000 to 9200
        dropped_2 = buf.write(np.arange(5_000, 12_200, dtype=np.float32))
        assert dropped_2 == 7_200
        assert buf.read_pointer == 9_200
        assert buf.available_samples == 3_000

        # Burst overflow #3: unaligned wraparound overflow (write 1337 samples: [12200..13537))
        # read_pointer jumps from 9200 to 10537
        dropped_3 = buf.write(np.arange(12_200, 13_537, dtype=np.float32))
        assert dropped_3 == 1_337
        assert buf.read_pointer == 10_537

        # Peek before consume_discontinuity: reports had_discontinuity=True at 10537 ms
        peeked = slicer.peek_next_slice()
        assert peeked is not None
        slice_after_burst, had_disc = peeked
        assert had_disc is True
        assert (slice_after_burst.start_ms, slice_after_burst.end_ms) == (10_537, 12_537)
        np.testing.assert_array_equal(
            slice_after_burst.samples, np.arange(10_537, 12_537, dtype=np.float32)
        )

        # consume_discontinuity() returns True once, then False
        assert slicer.consume_discontinuity() is True
        assert slicer.consume_discontinuity() is False

        # Commit slice -> read_pointer advances by stride (1500) to 12037; 1500 samples remain
        slicer.commit_slice()
        assert buf.read_pointer == 12_037
        assert buf.available_samples == 1_500
        assert slicer.peek_next_slice() is None

        # Drain tail: 1500 unread samples [12037..13537), padded to 2000 samples, end_ms=13537
        tail = slicer.drain_tail(zero_pad=True)
        assert tail is not None
        assert (tail.start_ms, tail.end_ms) == (12_037, 13_537)
        assert tail.num_samples == 2_000
        np.testing.assert_array_equal(
            tail.samples[:1_500], np.arange(12_037, 13_537, dtype=np.float32)
        )
        np.testing.assert_array_equal(tail.samples[1_500:], np.zeros(500, dtype=np.float32))
        assert slicer.drain_tail(zero_pad=True) is None

    def test_vad_coordinator_resync_chunked_pumping_and_flush_under_consecutive_overruns(
        self,
    ) -> None:
        """Test RingBufferVADCoordinator across:
        - Normal chunked pumping via max_samples
        - Overflow with n == capacity
        - Consecutive overflow with n > 2 * capacity + unaligned wraparound overflow
        - End-of-stream flush()
        """
        capacity = 100
        ring = RingBuffer(capacity=capacity, sample_rate=16_000)
        vad = _StrictVADIngestSpy()
        coordinator = RingBufferVADCoordinator(ring, vad)

        # 1. Write 75 samples [0..75), pump in chunks of max_samples=25
        ring.write(np.arange(0, 75, dtype=np.float32))
        s1 = coordinator.pump_available(max_samples=25)
        s2 = coordinator.pump_available(max_samples=25)
        assert [s.start_sample for s in s1] == [0]
        assert [s.start_sample for s in s2] == [25]
        assert vad.resync_history == []
        # 25 samples [50..75) remain unread in ring buffer

        # 2. Overflow with n == capacity (100 samples: [75..175))
        # 25 unread + 100 new = 125 -> drops 25 -> read_pointer jumps from 50 to 75
        dropped_a = ring.write(np.arange(75, 175, dtype=np.float32))
        assert dropped_a == 25
        assert ring.read_pointer == 75

        # Pump 2 chunks of max_samples=30 -> first chunk triggers resync(75), second does NOT
        chunk_a1 = coordinator.pump_available(max_samples=30)
        chunk_a2 = coordinator.pump_available(max_samples=30)
        assert vad.resync_history == [75]
        assert (chunk_a1[0].start_sample, chunk_a1[0].end_sample, chunk_a1[0].epoch) == (75, 105, 1)
        assert (chunk_a2[0].start_sample, chunk_a2[0].end_sample, chunk_a2[0].epoch) == (105, 135, 1)
        # 40 samples [135..175) remain unread

        # 3. Consecutive burst overflows before next pump:
        #    a) n > 2 * capacity: write 240 samples [175..415) -> read_pointer jumps to 315
        #    b) unaligned wraparound overflow: write 37 samples [415..452) -> read_pointer jumps to 352
        ring.write(np.arange(175, 415, dtype=np.float32))
        ring.write(np.arange(415, 452, dtype=np.float32))
        assert ring.read_pointer == 352
        assert ring.available_samples == 100

        # Pump 45 samples [352..397) -> triggers single resync(352)
        chunk_b1 = coordinator.pump_available(max_samples=45)
        assert vad.resync_history == [75, 352]
        assert (chunk_b1[0].start_sample, chunk_b1[0].end_sample, chunk_b1[0].epoch) == (352, 397, 2)

        # 4. Call flush() with 55 samples [397..452) still in RingBuffer
        flushed = coordinator.flush()
        assert len(flushed) == 2  # 1 span from remaining 55 samples + 1 span from vad.flush()
        assert (flushed[0].start_sample, flushed[0].end_sample, flushed[0].epoch) == (397, 452, 2)
        assert (flushed[1].start_sample, flushed[1].end_sample, flushed[1].epoch) == (452, 452, 2)
        assert vad.flushed_at_samples == [452]
        assert ring.available_samples == 0


# ============================================================================
# 4. End-to-End WaveformBuffer -> SegmentAudioHandoff -> AudioSlice Pipeline
# ============================================================================


class TestEndToEndWaveformHandoffPipeline:
    """End-to-end torture tests for WaveformBuffer -> SegmentAudioHandoff -> speech_segment_to_audio_slice."""

    def test_non_sample_aligned_intervals_and_stream_boundary_clipping_end_to_end(self) -> None:
        """Verify outward sample rounding, stream-start pre-roll clipping, post-roll readiness
        blocking, stream-end post-roll clipping after finish(), and conversion to AudioSlice.
        """
        sr = 16_000
        total_samples = 32_000  # 2.0 seconds
        # Deterministic waveform where each sample encodes its exact index scaled to [-1.0, 1.0]
        full_audio = (np.arange(total_samples, dtype=np.float32) / total_samples) * 1.8 - 0.9

        wb = WaveformBuffer(sample_rate=sr)
        handoff = SegmentAudioHandoff(wb, pre_roll_s=0.080, post_roll_s=0.080)  # 1280 samples each

        # Append first 1.0s in prime-sized chunks
        cursor = 0
        for step_len in (503, 1_009, 2_999, 4_001, 7_488):
            wb.append(full_audio[cursor : cursor + step_len])
            cursor += step_len
        assert cursor == 16_000

        # Case A: Segment near stream start [0.02003s, 0.15004s)
        # floor(0.02003 * 16000) = floor(320.48) = 320
        # ceil(0.15004 * 16000) = ceil(2400.64) = 2401
        # pre_roll = 1280 -> max(0, 320 - 1280) = 0 (clipped at stream start!)
        # post_roll = 1280 -> 2401 + 1280 = 3681
        seg_start = handoff.on_vad_finalized(FinalizedSpeechInterval(0.02003, 0.15004))
        assert seg_start.crop_start_time_s == 0.0
        assert seg_start.crop_end_time_s == pytest.approx(3_681 / sr)
        np.testing.assert_array_equal(seg_start.waveform, full_audio[0:3_681])

        slice_start = speech_segment_to_audio_slice(seg_start)
        assert isinstance(slice_start, AudioSlice)
        assert slice_start.start_ms == 0
        assert slice_start.end_ms == round((3_681 / sr) * 1000.0)
        assert slice_start.num_samples == 3_681
        np.testing.assert_array_equal(slice_start.samples, full_audio[0:3_681])

        # Case B: Segment near 1.0s temporary boundary [0.85s, 0.96s) needs post-roll up to 1.04s
        with pytest.raises(AudioWindowNotReadyError, match="post-roll"):
            handoff.on_vad_finalized(FinalizedSpeechInterval(0.85, 0.96))

        # Append remaining 1.0s [16000..32000) -> now [0.85s, 0.96s) succeeds!
        wb.append(full_audio[16_000:32_000])
        seg_mid = handoff.on_vad_finalized(FinalizedSpeechInterval(0.85, 0.96))
        assert seg_mid.crop_start_time_s == pytest.approx(0.77)
        assert seg_mid.crop_end_time_s == pytest.approx(1.04)

        # Case C: Segment at true end-of-stream [1.85002s, 1.97001s)
        # Before finish(), post-roll (up to ~2.05s) raises AudioWindowNotReadyError
        with pytest.raises(AudioWindowNotReadyError, match="post-roll"):
            handoff.on_vad_finalized(FinalizedSpeechInterval(1.85002, 1.97001))

        wb.finish()
        assert wb.is_finished is True
        seg_end = handoff.on_vad_finalized(FinalizedSpeechInterval(1.85002, 1.97001))
        # floor(1.85002 * 16000) = floor(29600.32) = 29600; 29600 - 1280 = 28320
        # ceil(1.97001 * 16000) = ceil(31520.16) = 31521; min(32000, 31521 + 1280) = 32000
        assert seg_end.crop_start_time_s == pytest.approx(28_320 / sr)
        assert seg_end.crop_end_time_s == pytest.approx(2.0)
        np.testing.assert_array_equal(seg_end.waveform, full_audio[28_320:32_000])

        slice_end = speech_segment_to_audio_slice(seg_end)
        assert slice_end.start_ms == 1_770
        assert slice_end.end_ms == 2_000
        assert slice_end.num_samples == 32_000 - 28_320

    def test_discard_before_watermark_enforcement_and_slice_isolation(self) -> None:
        """Verify discard_before() across multiple chunks enforces exact pre-roll watermark
        and returned AudioSlice owns an isolated copy of the waveform.
        """
        sr = 16_000
        wb = WaveformBuffer(sample_rate=sr)
        handoff = SegmentAudioHandoff(wb, pre_roll_s=0.050, post_roll_s=0.050)  # 800 samples each

        # Append 10 chunks of 3,200 samples each (total 32,000 samples = 2.0s)
        source = np.linspace(-1.0, 1.0, 32_000, dtype=np.float32)
        for i in range(10):
            wb.append(source[i * 3_200 : (i + 1) * 3_200])

        # Discard before 0.75s (sample 12,000, which splits chunk #3 [9600..12800))
        wb.discard_before(0.75)
        assert wb.start_time_s == pytest.approx(0.75)
        assert wb.end_time_s == pytest.approx(2.0)
        assert wb.retained_samples == 20_000

        # Speech at [0.78s, 0.90s) has speech_start >= 0.75s, BUT pre-roll reaches 0.73s (< 0.75s)!
        with pytest.raises(AudioDataUnavailableError, match="discarded"):
            handoff.on_vad_finalized(FinalizedSpeechInterval(0.78, 0.90))

        # Speech at [0.80s, 0.95s) has pre-roll starting at exactly 0.75s (sample 12,000) -> succeeds!
        seg = handoff.on_vad_finalized(FinalizedSpeechInterval(0.80, 0.95))
        assert seg.crop_start_time_s == pytest.approx(0.75)
        assert seg.crop_end_time_s == pytest.approx(1.00)
        assert seg.project_timestamp(0.05) == pytest.approx(0.80)
        np.testing.assert_array_equal(seg.waveform, source[12_000:16_000])

        audio_slice = speech_segment_to_audio_slice(seg)
        assert (audio_slice.start_ms, audio_slice.end_ms) == (750, 1_000)
        # Mutating audio_slice.samples must not mutate SpeechSegmentAudio.waveform
        audio_slice.samples[0] = 999.0
        assert seg.waveform[0] == source[12_000]


# ============================================================================
# 5. Audio Input Adapters (PcmStreamAudioSource & WavFileAudioSource) Torture
# ============================================================================


class TestAudioInputAdaptersTorture:
    """Torture tests for PcmStreamAudioSource and WavFileAudioSource."""

    @pytest.mark.asyncio
    async def test_pcm_stream_int16_full_scale_extremes(self) -> None:
        """Verify int16 full-scale extremes (-32768, 0, 32767) normalization and byte streaming."""
        extremes = np.array([-32768, -16384, 0, 16384, 32767], dtype=np.int16)
        src = PcmStreamAudioSource(extremes, chunk_size_samples=2, pcm_format="float32")

        chunks_f32: list[np.ndarray] = []
        while (c := src.read_chunk()) is not None:
            assert c.dtype == np.float32
            chunks_f32.append(c)

        joined = np.concatenate(chunks_f32)
        assert joined[0] == -1.0
        assert joined[1] == -0.5
        assert joined[2] == 0.0
        assert joined[3] == 0.5
        assert joined[4] == np.float32(32767.0 / 32768.0)

        # Also test stream_chunks in int16 mode (bit-exact preservation)
        src_i16 = PcmStreamAudioSource(extremes, chunk_size_samples=3, pcm_format="int16")
        raw_bytes = b"".join([b async for b in src_i16.stream_chunks()])
        decoded_i16 = np.frombuffer(raw_bytes, dtype=np.int16)
        assert decoded_i16.size == 5
        np.testing.assert_array_equal(decoded_i16, extremes)

    @pytest.mark.parametrize(
        "bad_samples",
        [
            np.array([0.0, np.nan, 0.5], dtype=np.float32),
            np.array([0.0, np.inf], dtype=np.float32),
            np.array([-np.inf, 0.0], dtype=np.float32),
            np.array([0.0, np.nan], dtype=np.float64),
            np.array([1e300], dtype=np.float64),  # Overflows float32 to +Inf
        ],
    )
    def test_pcm_stream_rejects_nan_and_inf(self, bad_samples: np.ndarray) -> None:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            with pytest.raises(ValueError, match="NaN or Inf"):
                PcmStreamAudioSource(bad_samples)

    def test_pcm_stream_clips_out_of_range_float32_and_float64(self) -> None:
        raw = np.array([-10.0, -1.0001, -0.25, 0.0, 0.75, 1.0001, 42.0], dtype=np.float64)
        src = PcmStreamAudioSource(raw, chunk_size_samples=10, pcm_format="float32")
        chunk = src.read_chunk()
        assert chunk is not None
        expected = np.array([-1.0, -1.0, -0.25, 0.0, 0.75, 1.0, 1.0], dtype=np.float32)
        np.testing.assert_array_equal(chunk, expected)

    @pytest.mark.asyncio
    async def test_pcm_stream_close_idempotency(self) -> None:
        samples = np.linspace(-1.0, 1.0, 100, dtype=np.float32)
        src = PcmStreamAudioSource(samples, chunk_size_samples=30, pcm_format="float32")

        first = src.read_chunk()
        assert first is not None and first.size == 30

        # Multiple close() calls must be idempotent and stop both read_chunk() and stream_chunks()
        src.close()
        src.close()
        src.close()
        assert src.read_chunk() is None
        assert [b async for b in src.stream_chunks()] == []

    @pytest.mark.parametrize("bad_rate", [8_000, 11_025, 22_050, 44_100, 48_000])
    def test_wav_file_rejects_non_16khz_sample_rates(self, tmp_path: Path, bad_rate: int) -> None:
        wav_path = tmp_path / f"rate_{bad_rate}.wav"
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(bad_rate)
            wf.writeframes(np.zeros(100, dtype=np.int16).tobytes())

        with pytest.raises(ValueError, match="sample rate must be 16000 Hz"):
            WavFileAudioSource(wav_path)

    @pytest.mark.parametrize("bad_sampwidth", [1, 3, 4])
    def test_wav_file_rejects_8bit_24bit_and_32bit_pcm(
        self, tmp_path: Path, bad_sampwidth: int
    ) -> None:
        wav_path = tmp_path / f"width_{bad_sampwidth}.wav"
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(bad_sampwidth)
            wf.setframerate(16_000)
            wf.writeframes(b"\x00" * (bad_sampwidth * 100))

        with pytest.raises(ValueError, match="16-bit PCM"):
            WavFileAudioSource(wav_path)

    @pytest.mark.asyncio
    async def test_wav_file_int16_extremes_and_close_idempotency(self, tmp_path: Path) -> None:
        wav_path = tmp_path / "extremes.wav"
        extremes = np.array([-32768, -1, 0, 1, 32767], dtype=np.int16)
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16_000)
            wf.writeframes(extremes.tobytes())

        # Verify read_chunk float32 normalization and close() idempotency
        src1 = WavFileAudioSource(wav_path, chunk_size_samples=3)
        c1 = src1.read_chunk()
        assert c1 is not None
        np.testing.assert_array_equal(
            c1, np.array([-1.0, -1.0 / 32768.0, 0.0], dtype=np.float32)
        )
        src1.close()
        src1.close()
        assert src1.read_chunk() is None
        assert [b async for b in src1.stream_chunks()] == []

        # Verify stream_chunks bit-exact int16 preservation and mid-stream close()
        src2 = WavFileAudioSource(wav_path, chunk_size_samples=2)
        streamed: list[bytes] = []
        async for chunk_bytes in src2.stream_chunks():
            streamed.append(chunk_bytes)
            if len(streamed) == 2:
                src2.close()
                src2.close()

        assert len(streamed) == 2
        reconstructed = np.frombuffer(b"".join(streamed), dtype=np.int16)
        np.testing.assert_array_equal(reconstructed, extremes[:4])

    def test_speech_segment_to_audio_slice_preserves_nonzero_duration_on_half_ms_bounds(
        self,
    ) -> None:
        """Verify sub-millisecond half-way sample bounds (1.5ms to 2.5ms at 16kHz)
        do not collapse a 16-sample (1.0ms) crop to 0ms duration due to banker's rounding.
        """
        waveform = np.zeros(160, dtype=np.float32)
        seg = make_speech_segment_audio(
            waveform,
            16_000,
            24 / 16_000,
            40 / 16_000,
            pre_roll_s=0.0,
            post_roll_s=0.0,
        )
        audio_slice = speech_segment_to_audio_slice(seg)
        assert audio_slice.num_samples == 16
        assert audio_slice.duration_ms >= 1

    def test_ring_buffer_write_rejects_2d_array_without_corrupting_read_pointer(self) -> None:
        buf = RingBuffer(capacity=10)
        buf.write(np.ones(8, dtype=np.float32))
        assert buf.read_pointer == 0
        assert buf.available_samples == 8

        with pytest.raises(ValueError, match="1-D"):
            buf.write(np.ones((6, 2), dtype=np.float32))

        # read_pointer and available_samples must remain untouched!
        assert buf.read_pointer == 0
        assert buf.available_samples == 8

    def test_ring_buffer_peek_zero_samples_checks_offset_bounds(self) -> None:
        from meeting_audio import BufferUnderrunError

        buf = RingBuffer(capacity=10)
        with pytest.raises(BufferUnderrunError):
            buf.peek(0, offset=5)

    def test_pipeline_config_exact_overlap_samples_and_slicer_sample_rate_match(self) -> None:
        cfg = PipelineConfig(sample_rate=16_000, window_duration_s=0.3, stride_s=0.1)
        assert cfg.window_samples == 4_800
        assert cfg.stride_samples == 1_600
        assert cfg.overlap_samples == 3_200
        assert cfg.window_samples - cfg.stride_samples == cfg.overlap_samples

        buf_mismatch = RingBuffer(capacity=16_000, sample_rate=8_000)
        with pytest.raises(ValueError, match="sample_rate"):
            SlidingWindowSlicer(ring_buffer=buf_mismatch, config=cfg)

    def test_vad_coordinator_rejects_nonpositive_max_samples(self) -> None:
        ring = RingBuffer(capacity=100, sample_rate=16_000)
        ring.write(np.zeros(20, dtype=np.float32))
        vad = _StrictVADIngestSpy()
        coordinator = RingBufferVADCoordinator(ring, vad)
        with pytest.raises(ValueError, match="max_samples"):
            coordinator.pump_available(max_samples=0)
        with pytest.raises(ValueError, match="max_samples"):
            coordinator.pump_available(max_samples=-5)


