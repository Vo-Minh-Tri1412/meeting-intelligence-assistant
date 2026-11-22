"""Persistent local media worker launched by the authenticated Node composition layer."""

import argparse
import json
import math
import os
import shutil
import subprocess
import time
import uuid
import wave
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path

from meeting_api.orchestration.audio_analysis import AudioAnalysisResult, AudioAnalysisService
from meeting_api.speaker_attribution import (
    assign_single_speaker,
    cluster_speakers_from_wav,
    merge_isolated_track_segments,
)
from meeting_audio.application.wav_transcription import transcribe_wav
from meeting_audio.paths import project_root
from meeting_audio.settings import AudioSettings

FORMATS = "mov,matroska,wav,mp3,aac,ogg,flac"


class MediaDependencyError(ValueError):
    """A missing media tool that can be reported without exposing provider internals."""


def _replace_file(temporary: Path, destination: Path) -> None:
    for attempt in range(8):
        try:
            os.replace(temporary, destination)
            return
        except PermissionError as exc:
            # Keep the previous complete file while a Windows reader/scanner
            # briefly denies the atomic replacement.
            if getattr(exc, "winerror", None) not in {5, 32, 33} or attempt == 7:
                raise
            time.sleep(min(0.02 * 2**attempt, 0.25))


def atomic_json(path: Path, value: dict) -> None:
    temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        _replace_file(temporary, path)
    finally:
        with suppress(OSError):
            temporary.unlink(missing_ok=True)


def resolve_media_executable(name: str, configured: str | None = None) -> str | None:
    if configured:
        executable = shutil.which(str(Path(configured).expanduser()))
        if not executable:
            raise MediaDependencyError(
                f"Configured {name} was not found. Check MEETING_AUDIO_{name.upper()}_EXECUTABLE."
            )
        return executable
    if executable := shutil.which(name):
        return executable

    # A long-running launcher may still have the PATH from before WinGet installed
    # FFmpeg. Resolve installed binaries directly instead of relying on a restart.
    binary = f"{name}.exe" if os.name == "nt" else name
    candidates = [project_root() / "runtime/tools/ffmpeg/bin" / binary]
    if local_app_data := os.environ.get("LOCALAPPDATA"):
        winget = Path(local_app_data) / "Microsoft/WinGet"
        candidates.append(winget / "Links" / f"{name}.exe")
        candidates.extend(sorted(
            (winget / "Packages").glob(f"Gyan.FFmpeg*/*/bin/{name}.exe"), reverse=True,
        ))
    return next((str(candidate.resolve()) for candidate in candidates if candidate.is_file()), None)


def prepare_seekable_playback(source: Path, settings: AudioSettings) -> Path | None:
    """Index MediaRecorder WebM without re-encoding or changing the source recording."""
    if source.suffix.lower() != ".webm" or not source.is_file():
        return None
    destination = source.parent / "playback.webm"
    if (destination.is_file() and destination.stat().st_size > 0
            and destination.stat().st_mtime_ns >= source.stat().st_mtime_ns):
        return destination
    ffmpeg = resolve_media_executable("ffmpeg", settings.ffmpeg_executable)
    if not ffmpeg:
        raise MediaDependencyError(
            "FFmpeg was not found. Install it or set MEETING_AUDIO_FFMPEG_EXECUTABLE on the server."
        )
    temporary = source.parent / f"playback.{uuid.uuid4().hex}.tmp.webm"
    try:
        converted = subprocess.run(
            [
                ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS,
                "-i", str(source), "-map", "0:v?", "-map", "0:a?", "-c", "copy",
                "-f", "webm", str(temporary),
            ],
            capture_output=True, timeout=900, check=False,
        )
        if converted.returncode or not temporary.is_file() or not temporary.stat().st_size:
            raise ValueError("Unable to prepare seekable playback from the WebM recording.")
        _replace_file(temporary, destination)
    finally:
        with suppress(OSError):
            temporary.unlink(missing_ok=True)
    return destination


def normalize_media(source: Path, destination: Path, settings: AudioSettings) -> dict:
    ffmpeg = resolve_media_executable("ffmpeg", settings.ffmpeg_executable)
    ffprobe = resolve_media_executable("ffprobe", settings.ffprobe_executable)
    if not ffmpeg or not ffprobe:
        raise MediaDependencyError(
            "FFmpeg or FFprobe was not found. Install both tools or set "
            "MEETING_AUDIO_FFMPEG_EXECUTABLE and MEETING_AUDIO_FFPROBE_EXECUTABLE on the server."
        )
    options = ["-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS]
    probe = subprocess.run(
        [ffprobe, "-v", "error", *options, "-show_format", "-show_streams", "-of", "json", str(source)],
        capture_output=True,
        timeout=60,
        check=False,
    )
    if probe.returncode:
        raise ValueError("Unable to read media file; verify the file format or integrity.")
    info = json.loads(probe.stdout)
    if not any(stream.get("codec_type") == "audio" for stream in info.get("streams", [])):
        raise ValueError("Media file contains no audio stream to transcribe.")
    raw_duration = info.get("format", {}).get("duration")
    try:
        duration = float(raw_duration) if raw_duration not in (None, "", "N/A") else 0.0
    except (TypeError, ValueError):
        duration = 0.0
    if not math.isfinite(duration):
        duration = 0.0
    if duration > 0:
        if settings.max_duration_seconds and duration > settings.max_duration_seconds:
            raise ValueError("Media exceeds the maximum configured server duration.")
        if duration * 16000 * 2 + 4096 > settings.max_upload_bytes:
            raise ValueError("Decoded audio exceeds the configured server upload budget.")
    duration_cap = (
        ["-t", str(settings.max_duration_seconds + 1)] if settings.max_duration_seconds else []
    )
    converted = subprocess.run(
        [
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *options,
            "-i", str(source), "-map", "0:a:0", "-vn", *duration_cap, "-ac", "1", "-ar", "16000",
            "-c:a", "pcm_s16le", "-fs", str(settings.max_upload_bytes), str(destination),
        ],
        capture_output=True,
        timeout=900,
        check=False,
    )
    if converted.returncode or not destination.exists():
        raise ValueError("Failed to extract 16 kHz mono audio from media file.")
    if duration <= 0:
        with wave.open(str(destination), "rb") as wav_file:
            rate = wav_file.getframerate() or 16000
            duration = wav_file.getnframes() / float(rate)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Unable to determine audio duration from media stream.")
    if settings.max_duration_seconds and duration > settings.max_duration_seconds:
        raise ValueError("Media exceeds the maximum configured server duration.")
    return {
        "durationSec": duration,
        "kind": "video" if any(s.get("codec_type") == "video" for s in info["streams"]) else "audio",
    }


def _apply_speaker_hint(
    wav_path: Path,
    segments: list,
    expected_speakers: int | None,
    participants: list[str],
) -> tuple[list, str]:
    if not expected_speakers or expected_speakers <= 0:
        return segments, "unspecified"
    if expected_speakers == 1:
        solo_name = participants[0] if len(participants) == 1 else "Speaker 1"
        return assign_single_speaker(segments, solo_name), "single_speaker_declared"
    if wav_path.exists():
        return cluster_speakers_from_wav(wav_path, segments, expected_speakers), "acoustic_clustering_estimated"
    return segments, "unspecified"


def process_job(
    directory: Path,
    *,
    analysis_only=False,
    service_factory=AudioAnalysisService,
    prepare=normalize_media,
    playback_preparer=prepare_seekable_playback,
    track_transcriber=transcribe_wav,
) -> None:
    request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
    prior_status = directory / "status.json"
    previous_metadata = json.loads(prior_status.read_text(encoding="utf-8")) if prior_status.exists() else {}
    metadata = {key: previous_metadata[key] for key in ("durationSec", "kind") if key in previous_metadata}

    raw_expected = request.get("expectedSpeakers")
    expected_speakers = int(raw_expected) if raw_expected not in (None, "", 0, "0") else None
    participants = [
        str(item).strip()
        for item in (request.get("participants") or [])
        if str(item).strip()
    ]
    speaker_tracks = request.get("speakerTracks") or []
    audio_settings = AudioSettings()

    def stage(status: str, **extra):
        atomic_json(
            directory / "status.json",
            {
                "status": status,
                "pid": os.getpid(),
                "updatedAt": datetime.now(UTC).isoformat(),
                **metadata,
                **extra,
            },
        )

    stage("preparing" if not analysis_only else "analyzing")
    try:
        if not analysis_only:
            playback_preparer(directory / request["sourceFile"], audio_settings)
        attribution_mode = "unspecified"
        if analysis_only:
            previous_payload = json.loads((directory / "result.json").read_text(encoding="utf-8"))
            previous = AudioAnalysisResult.model_validate(previous_payload)
            reused = previous.transcripts
            attribution_mode = previous.speaker_attribution_mode or "unspecified"
            service = service_factory(transcriber=lambda *_: reused)
        elif speaker_tracks:
            metadata.update(prepare(directory / request["sourceFile"], directory / "audio.wav", audio_settings))
            track_outputs = []
            for idx, track in enumerate(speaker_tracks):
                track_source = directory / str(track["file"])
                if not track_source.exists() or track_source.stat().st_size == 0:
                    continue
                track_wav = directory / f"speaker_track_{idx}.wav"
                try:
                    prepare(track_source, track_wav, audio_settings)
                except ValueError:
                    # Skip silent/corrupt auxiliary track while preserving active tracks.
                    continue
                segs = track_transcriber(track_wav, f"{directory.name}-spk-{idx}", settings=audio_settings)
                track_outputs.append(
                    (
                        str(track.get("speakerId") or f"Speaker {idx + 1}"),
                        int(track.get("offsetMs") or 0),
                        segs,
                    )
                )
            if track_outputs:
                attribution_mode = "isolated_tracks"
                merged = merge_isolated_track_segments(directory.name, track_outputs)
                unique_speakers = len({item[0] for item in track_outputs if item[0]})
                if not expected_speakers:
                    expected_speakers = unique_speakers or len(track_outputs)
                service = service_factory(transcriber=lambda *_: merged)
            else:
                service = service_factory()
        elif expected_speakers:
            metadata.update(prepare(directory / request["sourceFile"], directory / "audio.wav", audio_settings))
            attribution_mode = (
                "single_speaker_declared" if expected_speakers == 1 else "acoustic_clustering_estimated"
            )

            def hinted_transcribe(src, mid):
                raw_segs = track_transcriber(src, mid, settings=audio_settings)
                labeled, _ = _apply_speaker_hint(directory / "audio.wav", raw_segs, expected_speakers, participants)
                return labeled

            service = service_factory(transcriber=hinted_transcribe)
        else:
            metadata.update(prepare(directory / request["sourceFile"], directory / "audio.wav", audio_settings))
            service = service_factory()

        raw_started_at = request.get("meetingStartedAt")
        meeting_started_at = None
        if raw_started_at:
            text_started = str(raw_started_at).strip()
            if text_started.endswith("Z"):
                text_started = text_started[:-1] + "+00:00"
            meeting_started_at = datetime.fromisoformat(text_started)

        meeting_metadata = {
            "title": request.get("title"),
            "speaker_attribution_mode": attribution_mode,
            "expected_speakers": expected_speakers,
            "known_participants": participants,
            "agenda_note": request.get("agendaNote"),
        }

        result = service.analyze(
            directory / "audio.wav",
            directory.name,
            invoke_llm=request.get("invokeLlm", False),
            profile=request.get("profile") or "deep",
            meeting_started_at=meeting_started_at,
            workspace_context=request.get("workspaceContext"),
            meeting_metadata=meeting_metadata,
            on_stage=lambda name: stage(name) if not analysis_only or name == "analyzing" else None,
            on_transcript=None if analysis_only else lambda result: atomic_json(directory / "result.json", result.model_dump(mode="json")),
        )
        payload = result.model_dump(mode="json")
        if analysis_only:
            # Replace the AI result only. Retain the original serialized S02 rows and attribution.
            payload = {**previous_payload, **{key: payload[key] for key in (
                "assistant_status", "assistant_response", "assistant_error", "thought_summary", "proposal_batch", "profile",
            )}}
        atomic_json(directory / "result.json", payload)
        stage("ready")
    except Exception as exc:
        # Keep any prior transcript and source. Do not expose credentials or provider internals.
        stage(
            "failed",
            errorMessage=(
                str(exc) if isinstance(exc, MediaDependencyError) else
                "Processing did not complete. Check FFmpeg, ASR models, and server logs before retrying."
            ),
        )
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
