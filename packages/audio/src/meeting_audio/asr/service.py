"""Orchestration service bridging ASRBackendProtocol and ASRResultProjector."""

from __future__ import annotations

from typing import Any, Mapping

from meeting_audio.asr.contracts import ASRRequest, ASRResult, ProjectedASRResult
from meeting_audio.asr.projector import ASRResultProjector
from meeting_audio.asr.protocol import ASRBackendProtocol
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio


class ASRTranscriptionService:
    """Thin orchestrator that invokes an ASR backend and projects results to the session timeline."""

    def __init__(
        self,
        backend: ASRBackendProtocol,
        projector: ASRResultProjector | None = None,
    ) -> None:
        if not isinstance(backend, ASRBackendProtocol):
            raise TypeError("backend must implement ASRBackendProtocol")
        self.backend = backend
        self.projector = projector or ASRResultProjector()

    def process_segment(
        self,
        segment_audio: SpeechSegmentAudio,
        *,
        language: str | None = None,
        task: str = "transcribe",
        decoding_options: Mapping[str, Any] | None = None,
    ) -> tuple[ASRResult, ProjectedASRResult]:
        """Execute transcription and timeline projection for one SpeechSegmentAudio."""
        request = ASRRequest(
            segment_audio=segment_audio,
            language=language,
            task=task,
            decoding_options=decoding_options or {},
        )
        raw_result = self.backend.transcribe(request)
        projected = self.projector.project(raw_result, segment_audio)
        return raw_result, projected
