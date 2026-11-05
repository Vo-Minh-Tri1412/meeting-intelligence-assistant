"""Protocol defining the interface for all pluggable ASR backends."""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from meeting_audio.asr.contracts import ASRRequest, ASRResult


@runtime_checkable
class ASRBackendProtocol(Protocol):
    """Protocol defining the contract between audio handoff and any ASR backend.

    Backends must be independent of VAD internals, WaveformBuffer, and specific
    deep-learning inference frameworks.
    """

    @property
    def backend_name(self) -> str:
        """Identifying name or descriptor of the backend implementation."""
        ...

    def transcribe(self, request: ASRRequest) -> ASRResult:
        """Transcribe one speech segment request and return raw ASR results."""
        ...
