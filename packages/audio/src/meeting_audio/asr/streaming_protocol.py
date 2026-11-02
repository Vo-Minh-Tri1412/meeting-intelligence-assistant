"""Additive protocols for Track 1 Native Streaming ASR (Checkpoint 7C.2).

Preserves :class:`~meeting_audio.asr.protocol.ASRBackendProtocol` for Track 2 Offline /
Segmented ASR without modification (Condition C-01).
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

import numpy as np

from meeting_audio.asr.streaming_contracts import (
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
    StreamingSessionState,
)


@runtime_checkable
class StreamingASRSessionProtocol(Protocol):
    """Stateful per-stream ASR session lifecycle protocol.

    Conceptual Lifecycle:
        ``create_session`` -> ``accept_audio_chunk`` (decodes when ready)
        -> ``get_partial_result`` -> ``finalize`` -> ``reset`` or ``close``.
    """

    @property
    def session_id(self) -> str:
        """Unique identifier of this streaming session."""
        ...

    @property
    def sample_rate(self) -> int:
        """Source audio sample rate in Hz (8000 or 16000) locked for this session."""
        ...

    @property
    def state(self) -> StreamingSessionState:
        """Current lifecycle state of the session."""
        ...

    @property
    def is_finalized(self) -> bool:
        """True if :meth:`finalize` has been called on the current utterance."""
        ...

    @property
    def is_closed(self) -> bool:
        """True if :meth:`close` has been called on this session."""
        ...

    @property
    def next_sample_index(self) -> int:
        """Expected absolute source sample index for the next chunk when continuity tracking is used."""
        ...

    @property
    def total_source_samples(self) -> int:
        """Total caller source samples accepted in the current utterance."""
        ...

    def accept_audio_chunk(
        self,
        chunk: np.ndarray,
        *,
        sample_rate: int | None = None,
        first_sample_index: int | None = None,
    ) -> StreamingASRPartialResult:
        """Accept one mono float32 audio chunk, decode all ready frames, and return current partial snapshot."""
        ...

    def get_partial_result(self) -> StreamingASRPartialResult:
        """Return the current partial transcript snapshot without feeding new audio."""
        ...

    def finalize(self) -> StreamingASRFinalResult:
        """Flush resampler and model lookahead tail, decode remaining frames, and return final result."""
        ...

    def reset(
        self,
        *,
        sample_rate: int | None = None,
        start_sample: int = 0,
    ) -> None:
        """Reset session state and create a fresh stream for a new utterance."""
        ...

    def close(self) -> None:
        """Release underlying stream resources and mark session closed."""
        ...


@runtime_checkable
class StreamingASRBackendProtocol(Protocol):
    """Factory protocol for native streaming ASR backends."""

    @property
    def backend_name(self) -> str:
        """Identifier of this streaming backend."""
        ...

    @property
    def profile(self) -> StreamingChunkProfile:
        """Active streaming chunk profile configured on this backend."""
        ...

    @property
    def is_closed(self) -> bool:
        """True if :meth:`close` has been called on this backend."""
        ...

    def create_session(
        self,
        *,
        session_id: str | None = None,
        sample_rate: int = 16000,
        start_sample: int = 0,
    ) -> StreamingASRSessionProtocol:
        """Create a new isolated streaming session."""
        ...

    def close(self) -> None:
        """Close the backend and prevent creation of new sessions."""
        ...
