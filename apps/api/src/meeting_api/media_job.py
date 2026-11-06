"""Persistent local media worker launched by the authenticated Node composition layer."""

import argparse
import json
import math
import os
import shutil
import subprocess
import uuid
from datetime import UTC, datetime
from pathlib import Path

from meeting_api.orchestration.audio_analysis import AudioAnalysisResult, AudioAnalysisService
from meeting_audio.paths import project_root
from meeting_audio.settings import AudioSettings

FORMATS = "mov,matroska,wav,mp3,aac,ogg,flac"


def atomic_json(path: Path, value: dict) -> None:
    temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, path)


def normalize_media(source: Path, destination: Path, settings: AudioSettings) -> dict:
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise ValueError("Máy chủ chưa cài FFmpeg/FFprobe để đọc video và âm thanh.")
    options = ["-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS]
    probe = subprocess.run(
        [ffprobe, "-v", "error", *options, "-show_format", "-show_streams", "-of", "json", str(source)],
        capture_output=True, timeout=60, check=False,
    )
    if probe.returncode:
        raise ValueError("Không đọc được tệp media; kiểm tra định dạng hoặc tệp bị hỏng.")
    info = json.loads(probe.stdout)
    if not any(stream.get("codec_type") == "audio" for stream in info.get("streams", [])):
        raise ValueError("Tệp không có luồng âm thanh để nhận dạng.")
    duration = float(info.get("format", {}).get("duration", 0))
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Không xác định được thời lượng âm thanh.")
    if settings.max_duration_seconds and duration > settings.max_duration_seconds:
        raise ValueError("Media vượt thời lượng đã cấu hình trên máy chủ.")
    if duration * 16000 * 2 + 4096 > settings.max_upload_bytes:
        raise ValueError("Âm thanh sau giải mã vượt ngân sách dung lượng của máy chủ.")
    converted = subprocess.run(
        [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *options,
         "-i", str(source), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000",
         "-c:a", "pcm_s16le", "-fs", str(settings.max_upload_bytes), str(destination)],
        capture_output=True, timeout=900, check=False,
    )
    if converted.returncode or not destination.exists():
        raise ValueError("Không tách được âm thanh; kiểm tra tệp media.")
    return {
        "durationSec": duration,
        "kind": "video" if any(s.get("codec_type") == "video" for s in info["streams"]) else "audio",
    }


def process_job(directory: Path, *, analysis_only=False, service_factory=AudioAnalysisService,
                prepare=normalize_media) -> None:
    request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
    prior_status = directory / "status.json"
    previous_metadata = json.loads(prior_status.read_text(encoding="utf-8")) if prior_status.exists() else {}
    metadata = {key: previous_metadata[key] for key in ("durationSec", "kind") if key in previous_metadata}

    def stage(status: str, **extra):
        atomic_json(directory / "status.json", {
            "status": status, "pid": os.getpid(), "updatedAt": datetime.now(UTC).isoformat(),
            **metadata, **extra,
        })

    stage("preparing" if not analysis_only else "analyzing")
    try:
        if analysis_only:
            previous = AudioAnalysisResult.model_validate_json(
                (directory / "result.json").read_text(encoding="utf-8")
            )
            service = service_factory(transcriber=lambda *_: previous.transcripts)
        else:
            metadata.update(prepare(directory / request["sourceFile"], directory / "audio.wav", AudioSettings()))
            service = service_factory()
        result = service.analyze(
            directory / "audio.wav", directory.name,
            invoke_llm=request.get("invokeLlm", False), profile=request.get("profile", "fast"),
            on_stage=stage,
            on_transcript=lambda result: atomic_json(directory / "result.json", result.model_dump(mode="json")),
        )
        atomic_json(directory / "result.json", result.model_dump(mode="json"))
        stage("ready")
    except Exception:
        # Keep any prior transcript and source. Do not expose credentials or provider internals.
        stage("failed", errorMessage="Xử lý chưa hoàn tất. Kiểm tra FFmpeg, model ASR và log máy chủ rồi thử lại.")
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job-dir", type=Path, required=True)
    parser.add_argument("--analysis-only", action="store_true")
    args = parser.parse_args()
    directory = args.job_dir.resolve()
    root = (project_root() / "runtime/media").resolve()
    if directory.parent != root or not directory.is_dir():
        parser.error("Job directory must be an existing child of runtime/media")
    process_job(directory, analysis_only=args.analysis_only)


if __name__ == "__main__":
    main()
