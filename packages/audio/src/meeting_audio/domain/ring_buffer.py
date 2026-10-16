"""Non-blocking circular audio buffer with backpressure tracking.

The ring buffer stores raw float32 audio samples in a fixed-capacity
numpy array. When writes exceed capacity, the oldest samples are silently
overwritten (circular behavior) and the number of dropped samples is
returned so callers can log backpressure events.

Thread safety: This implementation is NOT thread-safe. The caller
(pipeline orchestrator) is responsible for serialising access via
asyncio single-threaded event loop.
"""

import numpy as np


class RingBuffer:
    """Fixed-capacity circular buffer for streaming audio samples.

    Parameters
    ----------
    capacity : int
        Maximum number of float32 samples the buffer can hold.
    sample_rate : int
        Sample rate in Hz — stored for downstream consumers that need it.
    """

    __slots__ = ("_buf", "_capacity", "_sample_rate", "_write_pos", "_count")

    def __init__(self, capacity: int, sample_rate: int) -> None:
        if capacity <= 0:
            raise ValueError("capacity must be strictly positive")
        if sample_rate <= 0:
            raise ValueError("sample_rate must be strictly positive")

        self._capacity = capacity
        self._sample_rate = sample_rate
        self._buf = np.zeros(capacity, dtype=np.float32)
        self._write_pos: int = 0  # total samples ever written (monotonic)
        self._count: int = 0  # current occupancy (≤ capacity)

    # --- properties ---

    @property
    def capacity(self) -> int:
        return self._capacity

    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def write_position(self) -> int:
        """Total number of samples written since creation or last reset (monotonic)."""
        return self._write_pos

    def __len__(self) -> int:
        """Current number of readable samples in the buffer."""
        return self._count

    # --- write ---

    def write(self, samples: np.ndarray) -> int:
        """Append *samples* to the buffer, returning the count of dropped samples.

        If the incoming chunk is larger than or causes the buffer to exceed
        its capacity, the oldest samples are silently overwritten.  The
        return value is the number of samples that were overwritten so the
        caller can emit a backpressure log.

        Returns 0 when no data was dropped.
        """
        n = len(samples)
        if n == 0:
            return 0

        if n >= self._capacity:
            # Incoming chunk is larger than the entire buffer — keep the tail.
            self._buf[:] = samples[-self._capacity:]
            dropped = (self._count + n) - self._capacity
            self._count = self._capacity
            self._write_pos += n
            return max(dropped, 0)

        head = self._write_pos % self._capacity
        tail = head + n

        if tail <= self._capacity:
            # No wrap needed — contiguous copy.
            self._buf[head:tail] = samples
        else:
            # Wrap: copy in two segments.
            first = self._capacity - head
            self._buf[head:] = samples[:first]
            self._buf[: n - first] = samples[first:]

        overflow = (self._count + n) - self._capacity
        dropped = max(overflow, 0)
        self._count = min(self._count + n, self._capacity)
        self._write_pos += n
        return dropped

    # --- read ---

    def read(self, num_samples: int) -> np.ndarray:
        """Return the most recent *num_samples* samples without consuming them.

        If fewer than *num_samples* are available, all available samples
        are returned.  The returned array is always a copy — mutations
        to it do not affect the buffer.
        """
        actual = min(num_samples, self._count)
        if actual == 0:
            return np.empty(0, dtype=np.float32)

        head = self._write_pos % self._capacity
        start = head - actual
        if start >= 0:
            return self._buf[start:head].copy()
        else:
            # Wrap read — two segments.
            return np.concatenate(
                [self._buf[start:], self._buf[:head]]
            ).copy()

    # --- reset ---

    def reset(self) -> None:
        """Clear all data and counters."""
        self._buf[:] = 0.0
        self._write_pos = 0
        self._count = 0
