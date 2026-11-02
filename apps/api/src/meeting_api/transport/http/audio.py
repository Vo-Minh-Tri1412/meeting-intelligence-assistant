"""Bounded, explicit WAV-to-transcript/Gemini endpoint."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request
from starlette.concurrency import run_in_threadpool

from meeting_api.orchestration.audio_analysis import (
    AnalysisBusyError,
    AudioAnalysisResult,
    AudioAnalysisService,
)
from meeting_audio.application.wav_transcription import MAX_AUDIO_BYTES
from meeting_audio.asr.backends.sherpa_offline import ASRBackendInitializationError
from meeting_intelligence.settings import ProfileName


def audio_router(service: AudioAnalysisService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/meetings/{meeting_id}/analyze-audio", response_model=AudioAnalysisResult)
    async def analyze_audio(
        request: Request,
        meeting_id: Annotated[str, Path(min_length=1, max_length=100, pattern=r"^[\w.-]+$")],
        invoke_llm: bool = False,
        profile: ProfileName = "fast",
        meeting_started_at: Annotated[datetime | None, Query()] = None,
    ):
        if request.headers.get("content-type", "").split(";")[0] not in {"audio/wav", "audio/x-wav"}:
            raise HTTPException(415, "Gửi WAV bằng Content-Type: audio/wav.")
        payload = bytearray()
        async for chunk in request.stream():
            if len(payload) + len(chunk) > MAX_AUDIO_BYTES:
                raise HTTPException(413, "WAV vượt giới hạn 24 MiB.")
            payload.extend(chunk)
        try:
            return await run_in_threadpool(
                service.analyze, bytes(payload), meeting_id, invoke_llm=invoke_llm,
                profile=profile, meeting_started_at=meeting_started_at,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        except AnalysisBusyError as exc:
            raise HTTPException(429, str(exc)) from None
        except ASRBackendInitializationError:
            raise HTTPException(503, "ASR chưa sẵn sàng. Cài extra asr và chạy scripts/fetch_audio_artifacts.py.") from None
        except RuntimeError:
            raise HTTPException(503, "ASR chưa tạo được transcript hoàn chỉnh; hãy thử lại.") from None

    return router
