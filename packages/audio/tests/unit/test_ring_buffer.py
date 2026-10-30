"""Unit tests for thread-safe circular RingBuffer with backpressure and tail drain."""

import numpy as np
import pytest

from meeting_audio.application.ring_buffer import BufferUnderrunError, RingBuffer


class TestRingBufferCreation:
    """Tests for RingBuffer construction and validation."""

    def test_create_with_valid_capacity(self) -> None:
        buf = RingBuffer(capacity=16000, sample_rate=16000)
        assert buf.capacity == 16000
        assert buf.sample_rate == 16000
        assert buf.available_samples == 0
        assert len(buf) == 0

    def test_create_with_duration_s(self) -> None:
        buf = RingBuffer(sample_rate=16000, duration_s=30.0)
        assert buf.capacity == 16000 * 30
        assert buf.available_samples == 0

    def test_reject_zero_or_negative_capacity(self) -> None:
        with pytest.raises(ValueError, match="capacity must be strictly positive"):
            RingBuffer(capacity=0, sample_rate=16000)
        with pytest.raises(ValueError, match="capacity must be strictly positive"):
            RingBuffer(capacity=-100, sample_rate=16000)

    def test_reject_invalid_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            RingBuffer(capacity=16000, sample_rate=0)
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            RingBuffer(capacity=16000, sample_rate=-16000)


class TestRingBufferLinearWriteRead:
    """Tests for linear sequential writing and reading."""

    def test_write_and_read_sequential(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(100, dtype=np.float32)
        dropped = buf.write(data)
        assert dropped == 0
        assert buf.available_samples == 100
        assert buf.write_pointer == 100
        assert buf.read_pointer == 0

        result = buf.read(100)
        np.testing.assert_array_equal(result, data)
        assert buf.available_samples == 0
        assert buf.read_pointer == 100

    def test_read_without_advance(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(50, dtype=np.float32)
        buf.write(data)

        # Read without advancing
        peeked = buf.read(50, advance=False)
        np.testing.assert_array_equal(peeked, data)
        assert buf.available_samples == 50
        assert buf.read_pointer == 0

        # Read with advance
        consumed = buf.read(50, advance=True)
        np.testing.assert_array_equal(consumed, data)
        assert buf.available_samples == 0
        assert buf.read_pointer == 50

    def test_peek_and_advance_read(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(100, dtype=np.float32)
        buf.write(data)

        peeked = buf.peek(30, offset=10)
        np.testing.assert_array_equal(peeked, data[10:40])
        assert buf.available_samples == 100

        buf.advance_read(20)
        assert buf.available_samples == 80
        assert buf.read_pointer == 20


class TestRingBufferUnderrun:
    """Tests for underrun detection when reading beyond available samples."""

    def test_read_more_than_available_raises_underrun(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(50, dtype=np.float32))

        with pytest.raises(BufferUnderrunError, match="Requested 100 samples but only 50 available"):
            buf.read(100)

    def test_read_from_empty_buffer_raises_underrun(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        with pytest.raises(BufferUnderrunError):
            buf.read(1)

    def test_peek_beyond_available_raises_underrun(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(50, dtype=np.float32))

        with pytest.raises(BufferUnderrunError):
            buf.peek(30, offset=30)  # 30 + 30 = 60 > 50

    def test_advance_read_beyond_available_raises_underrun(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(50, dtype=np.float32))

        with pytest.raises(BufferUnderrunError):
            buf.advance_read(51)


class TestRingBufferWraparoundAndOverrun:
    """Tests for circular wraparound and backpressure overrun callbacks."""

    def test_wraparound_maintains_chronological_order(self) -> None:
        buf = RingBuffer(capacity=100, sample_rate=16000)
        # Write 80, read 60 (20 remain)
        buf.write(np.arange(80, dtype=np.float32))
        first_read = buf.read(60)
        np.testing.assert_array_equal(first_read, np.arange(60, dtype=np.float32))
        assert buf.available_samples == 20

        # Write 50: wraps around buffer end (80 + 50 = 130 % 100)
        buf.write(np.arange(80, 130, dtype=np.float32))
        assert buf.available_samples == 70

        # Read all 70
        result = buf.read(70)
        expected = np.arange(60, 130, dtype=np.float32)
        np.testing.assert_array_equal(result, expected)

    def test_overrun_triggers_backpressure_callback(self) -> None:
        dropped_records: list[int] = []

        def callback(dropped: int) -> None:
            dropped_records.append(dropped)

        buf = RingBuffer(capacity=100, sample_rate=16000, on_backpressure=callback)
        buf.write(np.ones(80, dtype=np.float32))
        assert len(dropped_records) == 0

        # Writing 50 when 80 available -> total 130 -> 30 dropped
        dropped = buf.write(np.full(50, 2.0, dtype=np.float32))
        assert dropped == 30
        assert dropped_records == [30]
        assert buf.available_samples == 100
        # read_pointer was advanced by 30 to drop oldest unread samples
        assert buf.read_pointer == 30
        assert buf.write_pointer == 130

    def test_massive_chunk_exceeds_entire_capacity(self) -> None:
        buf = RingBuffer(capacity=50, sample_rate=16000)
        dropped = buf.write(np.arange(150, dtype=np.float32))
        assert dropped == 100
        assert buf.available_samples == 50
        result = buf.read(50)
        np.testing.assert_array_equal(result, np.arange(100, 150, dtype=np.float32))

    @pytest.mark.parametrize("pre_write,pre_read,chunk_len", [
        (30, 10, 50),   # unaligned pointers, n == capacity
        (30, 30, 50),   # empty but unaligned, n == capacity
        (45, 20, 50),   # wrap-around pre-state, n == capacity
        (30, 10, 75),   # unaligned, n > capacity
        (30, 30, 123),  # empty but unaligned, n > capacity
        (80, 40, 200),  # pre-state already overflowed once, multi-capacity write
    ])
    def test_unaligned_large_write_preserves_chronological_order(
        self, pre_write: int, pre_read: int, chunk_len: int
    ) -> None:
        """F-01: a write >= capacity must keep the newest samples in time order."""
        capacity = 50
        buf = RingBuffer(capacity=capacity, sample_rate=16000)
        buf.write(np.arange(pre_write, dtype=np.float32))
        if pre_read > 0:
            buf.read(pre_read)

        large_chunk = np.arange(1000, 1000 + chunk_len, dtype=np.float32)
        buf.write(large_chunk)

        assert buf.available_samples == capacity
        expected = large_chunk[-capacity:]
        np.testing.assert_array_equal(buf.peek(capacity), expected)
        np.testing.assert_array_equal(buf.drain(zero_pad=False), expected)

    def test_small_write_after_unaligned_large_write_stays_ordered(self) -> None:
        """F-01: the circular layout stays valid for subsequent small writes."""
        buf = RingBuffer(capacity=50, sample_rate=16000)
        buf.write(np.arange(17, dtype=np.float32))
        buf.write(np.arange(100, 160, dtype=np.float32))  # 60 > capacity
        buf.read(20)
        buf.write(np.arange(500, 510, dtype=np.float32))
        expected = np.concatenate(
            [np.arange(130, 160, dtype=np.float32), np.arange(500, 510, dtype=np.float32)]
        )
        np.testing.assert_array_equal(buf.read(40), expected)


class TestRingBufferZeroPaddedDrain:
    """Tests for zero-padded tail drain upon meeting closure."""

    def test_drain_all_available_without_padding(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(75, dtype=np.float32)
        buf.write(data)

        drained = buf.drain(zero_pad=False)
        np.testing.assert_array_equal(drained, data)
        assert buf.available_samples == 0
        assert buf.read_pointer == buf.write_pointer

    def test_drain_zero_padded_to_window(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(1, 41, dtype=np.float32)  # 40 samples
        buf.write(data)

        # Drain padded up to 100 samples
        drained = buf.drain(min_samples=100, zero_pad=True)
        assert len(drained) == 100
        np.testing.assert_array_equal(drained[:40], data)
        np.testing.assert_array_equal(drained[40:], np.zeros(60, dtype=np.float32))
        assert buf.available_samples == 0

    def test_drain_empty_buffer_with_zero_pad(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        drained = buf.drain(min_samples=50, zero_pad=True)
        assert len(drained) == 50
        np.testing.assert_array_equal(drained, np.zeros(50, dtype=np.float32))

    def test_drain_empty_buffer_without_pad(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        drained = buf.drain(zero_pad=False)
        assert len(drained) == 0


class TestRingBufferReset:
    """Tests for buffer reset."""

    def test_reset_clears_state(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(500, dtype=np.float32))
        buf.reset()
        assert buf.available_samples == 0
        assert buf.write_pointer == 0
        assert buf.read_pointer == 0
