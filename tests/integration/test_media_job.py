import json
import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from meeting_api.media_job import (
    MediaDependencyError,
    atomic_json,
    normalize_media,
    prepare_seekable_playback,
    process_job,
    resolve_media_executable,
)
from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_audio.settings import AudioSettings
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.ports.chat import AgentError


def segment(meeting_id):
    return TranscriptSegment(meeting_id=meeting_id, segment_id="s1", sequence=0, revision=1,
                             start_ms=0, end_ms=1000, speaker_id=None, text="Họp vào thứ Sáu.", is_final=True)


def test_media_tools_are_found_with_stale_path(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr("meeting_api.media_job.project_root", lambda: tmp_path)
    install = tmp_path / "Microsoft/WinGet/Packages/Gyan.FFmpeg.Essentials_test/ffmpeg-9/bin"
    install.mkdir(parents=True)
    for name in ("ffmpeg", "ffprobe"):
        executable = install / f"{name}.exe"
        executable.touch()
        assert resolve_media_executable(name) == str(executable.resolve())
    with pytest.raises(MediaDependencyError, match="MEETING_AUDIO_FFMPEG_EXECUTABLE"):
        resolve_media_executable("ffmpeg", str(tmp_path / "missing.exe"))


def test_worker_reports_missing_media_tools_and_preserves_transcript(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr("meeting_api.media_job.project_root", lambda: tmp_path)
    monkeypatch.setattr("meeting_api.media_job.shutil.which", lambda _: None)
    atomic_json(tmp_path / "request.json", {"sourceFile": "source.webm"})
    atomic_json(tmp_path / "result.json", {"transcripts": [{"text": "Saved evidence"}]})
    with pytest.raises(MediaDependencyError):
        process_job(tmp_path)
    status = json.loads((tmp_path / "status.json").read_text())
    assert status["status"] == "failed"
    assert "MEETING_AUDIO_FFMPEG_EXECUTABLE" in status["errorMessage"]
    assert json.loads((tmp_path / "result.json").read_text())["transcripts"]


def test_atomic_json_preserves_snapshot_and_cleans_up_on_persistent_windows_lock(tmp_path, monkeypatch):
    target = tmp_path / "status.json"
    atomic_json(target, {"status": "preparing"})
    attempts = []

    def locked_replace(*_):
        attempts.append(True)
        assert json.loads(target.read_text()) == {"status": "preparing"}
        error = PermissionError("Windows access denied")
        error.winerror = 5
        raise error

    monkeypatch.setattr("meeting_api.media_job.os.replace", locked_replace)
    monkeypatch.setattr("meeting_api.media_job.time.sleep", lambda _: None)
    with pytest.raises(PermissionError):
        atomic_json(target, {"status": "transcribing"})
    assert len(attempts) == 8
    assert json.loads(target.read_text()) == {"status": "preparing"}
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.skipif(os.name != "nt", reason="Exercises native Windows file sharing")
def test_atomic_json_retries_real_windows_file_lock(tmp_path):
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    target = tmp_path / "status.json"
    atomic_json(target, {"status": "preparing"})
    # Permit readers and writers but withhold FILE_SHARE_DELETE, as a Windows
    # scanner/reader can do while the worker tries to atomically replace JSON.
    handle = kernel.CreateFileW(str(target), 0x80000000, 3, None, 3, 0x80, None)
    assert handle != wintypes.HANDLE(-1).value
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            future = pool.submit(atomic_json, target, {"status": "transcribing"})
            time.sleep(0.08)
            assert not future.done()
            assert json.loads(target.read_text()) == {"status": "preparing"}
        finally:
            kernel.CloseHandle(handle)
        future.result(timeout=5)
    assert json.loads(target.read_text()) == {"status": "transcribing"}
    assert not list(tmp_path.glob("*.tmp"))


def test_worker_preserves_transcript_on_provider_failure_and_reuses_it_for_retry(tmp_path):
    atomic_json(tmp_path / "request.json", {"sourceFile": "source.mp4", "invokeLlm": True, "profile": "fast"})
    prepares, transcriptions, playbacks = [], [], []

    def prepare(*args):
        prepares.append(True)
        return {"durationSec": 1280, "kind": "video"}

    def transcribe(_, meeting_id):
        transcriptions.append(True)
        return [segment(meeting_id)]

    class FailingAgent:
        def reply(self, _):
            raise AgentError("Fixture quota")

        def close(self):
            pass

    def service_factory(**kwargs):
        return AudioAnalysisService(transcriber=kwargs.get("transcriber", transcribe),
                                    agent_factory=lambda _: FailingAgent())

    process_job(tmp_path, prepare=prepare, service_factory=service_factory,
                playback_preparer=lambda *_: playbacks.append(True))
    result = json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))
    assert result["assistant_status"] == "failed" and len(result["transcripts"]) == 1
    assert json.loads((tmp_path / "status.json").read_text())["status"] == "ready"
    process_job(tmp_path, analysis_only=True, prepare=prepare, service_factory=service_factory,
                playback_preparer=lambda *_: playbacks.append(True))
    assert len(prepares) == len(transcriptions) == 1
    assert len(playbacks) == 1
    assert json.loads((tmp_path / "status.json").read_text())["durationSec"] == 1280


@pytest.mark.skipif(not resolve_media_executable("ffmpeg"), reason="FFmpeg is an external media dependency")
def test_real_video_conversion_and_rejection_of_video_without_audio(tmp_path, monkeypatch):
    ffmpeg = resolve_media_executable("ffmpeg")
    settings = AudioSettings(
        ffmpeg_executable=ffmpeg, ffprobe_executable=resolve_media_executable("ffprobe"),
    )
    monkeypatch.setenv("PATH", "")
    source = tmp_path / "source.mp4"
    subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=black:s=96x64:r=1",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "1",
                    "-c:v", "mpeg4", "-c:a", "aac", str(source)], check=True)
    metadata = normalize_media(source, tmp_path / "audio.wav", settings)
    assert metadata["kind"] == "video" and 0.9 <= metadata["durationSec"] <= 1.2
    import wave

    with wave.open(str(tmp_path / "audio.wav")) as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (16000, 1, 2)
    silent = tmp_path / "silent.mp4"
    subprocess.run([ffmpeg, "-v", "error", "-i", str(source), "-an", "-c:v", "copy", str(silent)], check=True)
    with pytest.raises(ValueError, match="no audio stream"):
        normalize_media(silent, tmp_path / "unused.wav", settings)

    # Simulate live browser MediaRecorder WebM stream where container header omits duration
    streamed_webm = tmp_path / "live_recording.webm"
    proc = subprocess.run(
        [
            ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000",
            "-t", "1", "-c:a", "libopus", "-f", "webm", "pipe:1",
        ],
        capture_output=True,
        check=True,
    )
    streamed_webm.write_bytes(proc.stdout)
    webm_meta = normalize_media(streamed_webm, tmp_path / "webm_audio.wav", settings)
    assert webm_meta["kind"] == "audio" and 0.85 <= webm_meta["durationSec"] <= 1.25


@pytest.mark.skipif(not resolve_media_executable("ffmpeg"), reason="FFmpeg is an external media dependency")
@pytest.mark.parametrize("with_video", [False, True])
def test_streamed_webm_gets_indexed_playback_without_changing_source(tmp_path, with_video):
    ffmpeg, ffprobe = resolve_media_executable("ffmpeg"), resolve_media_executable("ffprobe")
    video = ["-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10"] if with_video else []
    encoded = subprocess.run(
        [ffmpeg, "-v", "error", *video, "-f", "lavfi", "-i", "sine=sample_rate=48000",
         "-t", "3", "-c:v", "libvpx-vp9", "-c:a", "libopus", "-live", "1", "-f", "webm", "pipe:1"],
        capture_output=True, check=True,
    ).stdout
    source = tmp_path / "source.webm"
    source.write_bytes(encoded)

    def probe(path):
        return json.loads(subprocess.run(
            [ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
            capture_output=True, check=True,
        ).stdout)

    original = probe(source)
    assert "duration" not in original["format"]
    playback = prepare_seekable_playback(source, AudioSettings())
    indexed = probe(playback)
    assert 3 <= float(indexed["format"]["duration"]) < 3.1
    assert [(s["codec_type"], s["codec_name"]) for s in indexed["streams"]] == [
        (s["codec_type"], s["codec_name"]) for s in original["streams"]
    ]
    assert source.read_bytes() == encoded
    modified = playback.stat().st_mtime_ns
    assert prepare_seekable_playback(source, AudioSettings()) == playback
    assert playback.stat().st_mtime_ns == modified
    assert not list(tmp_path.glob("*.tmp.webm"))
