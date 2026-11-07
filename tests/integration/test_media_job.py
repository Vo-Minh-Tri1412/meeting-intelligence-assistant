import json
import shutil
import subprocess
import wave
from pathlib import Path

import pytest

from meeting_api.media_job import atomic_json, normalize_media, process_job
from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_audio.application.wav_transcription import ASRSegmentError
from meeting_audio.settings import AudioSettings
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.ports.chat import AgentError


def segment(meeting_id):
    return TranscriptSegment(meeting_id=meeting_id, segment_id="s1", sequence=0, revision=1,
                             start_ms=0, end_ms=1000, speaker_id=None, text="Họp vào thứ Sáu.", is_final=True)


def test_worker_preserves_transcript_on_provider_failure_and_reuses_it_for_retry(tmp_path):
    atomic_json(tmp_path / "request.json", {"sourceFile": "source.mp4", "invokeLlm": True, "profile": "fast"})
    prepares, transcriptions = [], []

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

    process_job(tmp_path, prepare=prepare, service_factory=service_factory)
    result = json.loads((tmp_path / "result.json").read_text(encoding="utf-8"))
    assert result["assistant_status"] == "failed" and len(result["transcripts"]) == 1
    assert json.loads((tmp_path / "status.json").read_text())["status"] == "ready"
    process_job(tmp_path, analysis_only=True, prepare=prepare, service_factory=service_factory)
    assert len(prepares) == len(transcriptions) == 1
    assert json.loads((tmp_path / "status.json").read_text())["durationSec"] == 1280


def test_worker_reports_the_source_interval_of_an_asr_failure(tmp_path):
    atomic_json(tmp_path / "request.json", {"sourceFile": "source.wav", "invokeLlm": False})

    def fail(*_):
        raise ASRSegmentError(24.18, 44.02, "Failed to allocate memory for requested buffer")

    with pytest.raises(ASRSegmentError):
        process_job(
            tmp_path,
            prepare=lambda *_: {"kind": "audio", "durationSec": 223},
            service_factory=lambda: AudioAnalysisService(transcriber=fail),
        )

    status = json.loads((tmp_path / "status.json").read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert status["errorMessage"] == "Not enough memory for S02 transcription at 24.18–44.02 seconds."


@pytest.mark.skipif(
    not shutil.which("ffmpeg") or not shutil.which("ffprobe"),
    reason="FFmpeg and FFprobe are external media dependencies",
)
def test_configured_ffmpeg_directory_works_without_system_path(tmp_path, monkeypatch):
    tool_directory = Path(shutil.which("ffmpeg")).parent
    source = tmp_path / "input.wav"
    with wave.open(str(source), "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(16000)
        writer.writeframes(b"\x00\x00" * 16000)

    monkeypatch.setenv("PATH", "")
    assert shutil.which("ffmpeg") is None
    destination = tmp_path / "normalized.wav"
    metadata = normalize_media(
        source,
        destination,
        AudioSettings(_env_file=None, ffmpeg_dir=tool_directory),
    )

    assert metadata["kind"] == "audio"
    assert metadata["durationSec"] == pytest.approx(1.0)
    with wave.open(str(destination), "rb") as audio:
        assert (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (16000, 1, 2)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg is an external media dependency")
def test_real_video_conversion_and_rejection_of_video_without_audio(tmp_path):
    source = tmp_path / "source.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=96x64:r=1",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "1",
                    "-c:v", "mpeg4", "-c:a", "aac", str(source)], check=True)
    metadata = normalize_media(source, tmp_path / "audio.wav", AudioSettings())
    assert metadata["kind"] == "video" and 0.9 <= metadata["durationSec"] <= 1.2
    import wave

    with wave.open(str(tmp_path / "audio.wav")) as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (16000, 1, 2)
    silent = tmp_path / "silent.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(source), "-an", "-c:v", "copy", str(silent)], check=True)
    with pytest.raises(ValueError, match="no audio stream"):
        normalize_media(silent, tmp_path / "unused.wav", AudioSettings())

    # Simulate live browser MediaRecorder WebM stream where container header omits duration
    streamed_webm = tmp_path / "live_recording.webm"
    proc = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000",
            "-t", "1", "-c:a", "libopus", "-f", "webm", "pipe:1",
        ],
        capture_output=True,
        check=True,
    )
    streamed_webm.write_bytes(proc.stdout)
    webm_meta = normalize_media(streamed_webm, tmp_path / "webm_audio.wav", AudioSettings())
    assert webm_meta["kind"] == "audio" and 0.85 <= webm_meta["durationSec"] <= 1.25
