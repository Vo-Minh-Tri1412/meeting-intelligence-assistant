"""Thread-safe circular RingBuffer with non-blocking pointer arithmetic and backpressure handling."""

import threading
from collections.abc import Callable

import numpy as np


class BufferUnderrunError(Exception):
    """Raised when attempting to read more samples than currently available in the buffer."""


class RingBuffer:
    """Thread-safe circular buffer for streaming audio samples.

    Stores raw float32 audio samples in a preallocated contiguous numpy array.
    Supports concurrent writes and reads with non-blocking pointer arithmetic,
    backpressure overflow triggers, underrun detection, and zero-padded tail draining.

    Parameters
    ----------
    capacity : int | None
        Maximum number of float32 samples the buffer can hold.
        If None, computed as int(sample_rate * duration_s).
    sample_rate : int
        Sample rate in Hz (default 16000).
    duration_s : float
        Buffer capacity duration in seconds (default 30.0 s).
    on_backpressure : Callable[[int], None] | None
        Optional callback invoked with the number of dropped samples when an overrun occurs.
    """

    def __init__(
        self,
        capacity: int | None = None,
        sample_rate: int = 16000,
        duration_s: float = 30.0,
        on_backpressure: Callable[[int], None] | None = None,
    ) -> None:
        if sample_rate <= 0:
            raise ValueError("sample_rate must be strictly positive")

        if capacity is None:
            if duration_s <= 0:
                raise ValueError("duration_s must be strictly positive")
            capacity = int(sample_rate * duration_s)

        if capacity <= 0:
            raise ValueError("capacity must be strictly positive")

        self._capacity = capacity
        self._sample_rate = sample_rate
        self._on_backpressure = on_backpressure
        self._lock = threading.Lock()

        self._buf = np.zeros(capacity, dtype=np.float32)
        self._write_pointer: int = 0  # Total samples written (monotonic)
        self._read_pointer: int = 0   # Total samples read / consumed (monotonic)

    # --- Properties ---

    @property
    def capacity(self) -> int:
        return self._capacity

    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def write_pointer(self) -> int:
        """Total number of samples written since creation or reset."""
        with self._lock:
            return self._write_pointer

    @property
    def read_pointer(self) -> int:
        """Total number of samples consumed since creation or reset."""
        with self._lock:
            return self._read_pointer

    @property
    def available_samples(self) -> int:
        """Number of unread samples currently available in the buffer."""
        with self._lock:
            return self._write_pointer - self._read_pointer

    def __len__(self) -> int:
        """Current number of available samples."""
        return self.available_samples

    # --- Write ---

    def write(self, samples: np.ndarray) -> int:
        """Write audio samples into the buffer.

        If write exceeds capacity, oldest unread samples are overwritten
        (overrun protection), read_pointer is advanced to maintain valid
        contiguous history, and on_backpressure callback is triggered.

        Returns the number of dropped samples (0 if no overrun).
        """
        samples = np.asarray(samples)
        if samples.ndim != 1:
            raise ValueError(f"samples must be a 1-D array, got {samples.ndim}-D")
        if len(samples) == 0:
            return 0

        # Ensure float32 format
        if samples.dtype != np.float32:
            samples = samples.astype(np.float32)

        n = len(samples)

        with self._lock:
            current_avail = self._write_pointer - self._read_pointer
            overflow = (current_avail + n) - self._capacity
            dropped = max(0, overflow)

            if dropped > 0:
                # Advance read_pointer to discard oldest unread samples
                self._read_pointer += dropped

            if n >= self._capacity:
                # Incoming chunk covers the whole buffer: keep the newest capacity
                # samples, laid out so that the (new) read position maps to the
                # oldest kept sample. Writing from index 0 would rotate the data
                # whenever the pointers are not capacity-aligned (audit F-01).
                kept = samples[-self._capacity :]
                start_pos = (self._write_pointer + n - self._capacity) % self._capacity
                first = self._capacity - start_pos
                self._buf[start_pos:] = kept[:first]
                self._buf[:start_pos] = kept[first:]
            else:
                head = self._write_pointer % self._capacity
                tail = head + n
                if tail <= self._capacity:
                    self._buf[head:tail] = samples
                else:
                    first = self._capacity - head
                    self._buf[head:] = samples[:first]
                    self._buf[: n - first] = samples[first:]

            self._write_pointer += n

        if dropped > 0 and self._on_backpressure is not None:
            self._on_backpressure(dropped)

        return dropped

    # --- Read & Peek ---

    def read(self, num_samples: int, advance: bool = True) -> np.ndarray:
        """Read and optionally advance read_pointer by *num_samples*.

        Raises BufferUnderrunError if num_samples > available_samples.
        """
        if num_samples < 0:
            raise ValueError("num_samples must be non-negative")
        if num_samples == 0:
            return np.empty(0, dtype=np.float32)

        with self._lock:
            avail = self._write_pointer - self._read_pointer
            if num_samples > avail:
                raise BufferUnderrunError(
                    f"Requested {num_samples} samples but only {avail} available"
                )

            start_pos = self._read_pointer % self._capacity
            end_pos = start_pos + num_samples

            if end_pos <= self._capacity:
                data = self._buf[start_pos:end_pos].copy()
            else:
                first = self._capacity - start_pos
                data = np.concatenate(
                    [self._buf[start_pos:], self._buf[: num_samples - first]]
                ).copy()

            if advance:
                self._read_pointer += num_samples

            return data

    def peek(self, num_samples: int, offset: int = 0) -> np.ndarray:
        """Inspect *num_samples* at *offset* without advancing read_pointer.

        Raises BufferUnderrunError if offset + num_samples > available_samples.
        """
        if num_samples < 0 or offset < 0:
            raise ValueError("num_samples and offset must be non-negative")

        with self._lock:
            avail = self._write_pointer - self._read_pointer
            if offset + num_samples > avail:
                raise BufferUnderrunError(
                    f"Requested offset {offset} + {num_samples} samples ({offset + num_samples}) "
                    f"exceeds available {avail}"
                )
            if num_samples == 0:
                return np.empty(0, dtype=np.float32)

            start_pos = (self._read_pointer + offset) % self._capacity
            end_pos = start_pos + num_samples

            if end_pos <= self._capacity:
                return self._buf[start_pos:end_pos].copy()
            else:
                first = self._capacity - start_pos
                return np.concatenate(
                    [self._buf[start_pos:], self._buf[: num_samples - first]]
                ).copy()

    def advance_read(self, num_samples: int) -> None:
        """Advance read pointer by num_samples without copying data."""
        if num_samples < 0:
            raise ValueError("num_samples must be non-negative")
        with self._lock:
            avail = self._write_pointer - self._read_pointer
            if num_samples > avail:
                raise BufferUnderrunError(
                    f"Cannot advance {num_samples} samples; only {avail} available"
                )
            self._read_pointer += num_samples

    # --- Drain ---

    def drain(self, min_samples: int | None = None, zero_pad: bool = True) -> np.ndarray:
        """Drain all remaining unread samples from the buffer.

        If min_samples is specified and available samples < min_samples:
        - If zero_pad is True: pads output array with zeros up to min_samples.
        - If zero_pad is False: returns only actual available samples.
        Advances read_pointer to write_pointer.
        """
        with self._lock:
            avail = self._write_pointer - self._read_pointer
            if avail == 0:
                if min_samples is not None and zero_pad and min_samples > 0:
                    return np.zeros(min_samples, dtype=np.float32)
                return np.empty(0, dtype=np.float32)

            start_pos = self._read_pointer % self._capacity
            end_pos = start_pos + avail

            if end_pos <= self._capacity:
                data = self._buf[start_pos:end_pos].copy()
            else:
                first = self._capacity - start_pos
                data = np.concatenate(
                    [self._buf[start_pos:], self._buf[: avail - first]]
                ).copy()

            self._read_pointer = self._write_pointer

            if min_samples is not None and len(data) < min_samples:
                if zero_pad:
                    padded = np.zeros(min_samples, dtype=np.float32)
                    padded[: len(data)] = data
                    return padded

            return data

    # --- Reset ---

    def reset(self) -> None:
        """Reset buffer state and pointers to zero."""
        with self._lock:
            self._buf[:] = 0.0
            self._write_pointer = 0
            self._read_pointer = 0
