"""Unit tests for RingBuffer — non-blocking circular audio buffer."""

import numpy as np
import pytest

from meeting_audio.domain.ring_buffer import RingBuffer


class TestRingBufferCreation:
    """Tests for RingBuffer construction and validation."""

    def test_create_with_valid_capacity(self) -> None:
        buf = RingBuffer(capacity=16000, sample_rate=16000)
        assert buf.capacity == 16000
        assert buf.sample_rate == 16000
        assert len(buf) == 0

    def test_reject_zero_capacity(self) -> None:
        with pytest.raises(ValueError, match="capacity must be strictly positive"):
            RingBuffer(capacity=0, sample_rate=16000)

    def test_reject_negative_capacity(self) -> None:
        with pytest.raises(ValueError, match="capacity must be strictly positive"):
            RingBuffer(capacity=-100, sample_rate=16000)

    def test_reject_zero_sample_rate(self) -> None:
        with pytest.raises(ValueError, match="sample_rate must be strictly positive"):
            RingBuffer(capacity=16000, sample_rate=0)


class TestRingBufferWrite:
    """Tests for writing audio samples to the buffer."""

    def test_write_single_chunk(self) -> None:
        buf = RingBuffer(capacity=16000, sample_rate=16000)
        chunk = np.ones(100, dtype=np.float32)
        buf.write(chunk)
        assert len(buf) == 100

    def test_write_multiple_chunks(self) -> None:
        buf = RingBuffer(capacity=16000, sample_rate=16000)
        chunk = np.ones(100, dtype=np.float32)
        buf.write(chunk)
        buf.write(chunk)
        assert len(buf) == 200

    def test_write_fills_to_capacity(self) -> None:
        buf = RingBuffer(capacity=200, sample_rate=16000)
        chunk = np.ones(200, dtype=np.float32)
        buf.write(chunk)
        assert len(buf) == 200

    def test_write_wraps_around_circular(self) -> None:
        """When buffer overflows, oldest data is overwritten (circular behavior)."""
        buf = RingBuffer(capacity=100, sample_rate=16000)
        first = np.full(80, 1.0, dtype=np.float32)
        second = np.full(50, 2.0, dtype=np.float32)
        buf.write(first)
        buf.write(second)
        # Buffer should hold the newest 100 samples: last 30 of first + all 50 of second
        assert len(buf) == 100

    def test_write_overflows_sets_flag(self) -> None:
        """Overflow is tracked for backpressure logging."""
        buf = RingBuffer(capacity=100, sample_rate=16000)
        chunk = np.ones(150, dtype=np.float32)
        dropped = buf.write(chunk)
        assert dropped == 50

    def test_write_no_overflow_returns_zero(self) -> None:
        buf = RingBuffer(capacity=100, sample_rate=16000)
        chunk = np.ones(50, dtype=np.float32)
        dropped = buf.write(chunk)
        assert dropped == 0

    def test_write_empty_chunk(self) -> None:
        buf = RingBuffer(capacity=100, sample_rate=16000)
        chunk = np.zeros(0, dtype=np.float32)
        dropped = buf.write(chunk)
        assert dropped == 0
        assert len(buf) == 0


class TestRingBufferRead:
    """Tests for reading audio data from the buffer."""

    def test_read_all(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(100, dtype=np.float32)
        buf.write(data)
        result = buf.read(100)
        np.testing.assert_array_equal(result, data)

    def test_read_partial(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(100, dtype=np.float32)
        buf.write(data)
        result = buf.read(50)
        np.testing.assert_array_equal(result, data[-50:])

    def test_read_more_than_available_returns_available(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        data = np.arange(50, dtype=np.float32)
        buf.write(data)
        result = buf.read(100)
        np.testing.assert_array_equal(result, data)

    def test_read_from_empty_buffer(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        result = buf.read(100)
        assert len(result) == 0

    def test_read_preserves_order_after_wrap(self) -> None:
        """After circular wrap, read should return data in chronological order."""
        buf = RingBuffer(capacity=100, sample_rate=16000)
        # Write 80 samples
        first = np.arange(80, dtype=np.float32)
        buf.write(first)
        # Write another 50 — causes wrap, overwriting first 30
        second = np.arange(80, 130, dtype=np.float32)
        buf.write(second)
        result = buf.read(100)
        expected = np.arange(30, 130, dtype=np.float32)
        np.testing.assert_array_equal(result, expected)


class TestRingBufferWritePosition:
    """Tests for the write_position property tracking total samples written."""

    def test_initial_write_position_is_zero(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        assert buf.write_position == 0

    def test_write_position_increments(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(100, dtype=np.float32))
        assert buf.write_position == 100
        buf.write(np.ones(200, dtype=np.float32))
        assert buf.write_position == 300

    def test_write_position_continues_past_capacity(self) -> None:
        """write_position is the total number of samples ever written, not clamped to capacity."""
        buf = RingBuffer(capacity=100, sample_rate=16000)
        buf.write(np.ones(150, dtype=np.float32))
        assert buf.write_position == 150


class TestRingBufferReset:
    """Tests for buffer reset."""

    def test_reset_clears_data(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(500, dtype=np.float32))
        buf.reset()
        assert len(buf) == 0
        assert buf.write_position == 0

    def test_read_after_reset_is_empty(self) -> None:
        buf = RingBuffer(capacity=1000, sample_rate=16000)
        buf.write(np.ones(500, dtype=np.float32))
        buf.reset()
        result = buf.read(100)
        assert len(result) == 0
