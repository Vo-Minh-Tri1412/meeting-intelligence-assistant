"""Bounded, explicit WAV transcription and LLM analysis endpoint."""

from datetime import datetime
from tempfile import SpooledTemporaryFile
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request
from starlette.concurrency import run_in_threadpool

from meeting_api.orchestration.audio_analysis import (
    AnalysisBusyError,
    AudioAnalysisResult,
    AudioAnalysisService,
)
from meeting_audio.asr.backends.sherpa_offline import ASRBackendInitializationError
from meeting_audio.paths import project_root
from meeting_intelligence.settings import ProfileName


def audio_router(service: AudioAnalysisService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/audio-limits")
    def limits():
        return service.audio_settings.model_dump()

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
        try:
            temporary = project_root() / "runtime/uploads/audio_analysis"
            temporary.mkdir(parents=True, exist_ok=True)
            settings = service.audio_settings
            with SpooledTemporaryFile(max_size=settings.upload_memory_bytes, dir=temporary,
                                      mode="w+b") as payload:
                total = 0
                async for chunk in request.stream():
                    total += len(chunk)
                    if total > settings.max_upload_bytes:
                        raise HTTPException(413, f"WAV vượt giới hạn đã cấu hình: {settings.max_upload_bytes} byte.")
                    await run_in_threadpool(payload.write, chunk)
                payload.seek(0)
                return await run_in_threadpool(
                    service.analyze, payload, meeting_id, invoke_llm=invoke_llm,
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
