import json
from datetime import datetime

from fastapi.testclient import TestClient

from meeting_api.main import create_app
from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_audio.settings import AudioSettings
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.ports.chat import AgentError


def fixture_segment(meeting_id):
    return TranscriptSegment(meeting_id=meeting_id, segment_id="segment-000000", sequence=0,
                             revision=2, start_ms=1000, end_ms=3000, speaker_id=None,
                             text="Quân phụ trách báo cáo, hạn nộp ngày mai.", is_final=True)


class Agent:
    closed = False
    message = ""

    def reply(self, message):
        self.message = message
        return "Cần xác nhận Quân là thành viên nào."

    def close(self):
        self.closed = True


def test_http_transcript_then_explicit_llm_preserves_shared_contract_and_meeting_time():
    agent = Agent()
    calls = []

    def transcribe(payload, meeting_id):
        calls.append(payload.read())
        return [fixture_segment(meeting_id)]

    service = AudioAnalysisService(transcriber=transcribe, agent_factory=lambda _: agent)
    client = TestClient(create_app(audio_service=service))
    response = client.post("/api/meetings/demo/analyze-audio", content=b"fixture",
                           headers={"Content-Type": "audio/wav"},
                           params={"invoke_llm": "true", "meeting_started_at": "2026-11-02T10:00:00+07:00"})
    assert response.status_code == 200
    result = response.json()
    assert result["assistant_status"] == "completed"
    assert result["transcripts"][0]["revision"] == 2
    assert calls == [b"fixture"] and agent.closed
    prompt = json.loads(agent.message.split("\n", 1)[1])
    assert prompt["transcripts"][0]["utterance_at"] == "2026-11-02T10:00:01+07:00"
    assert prompt["transcripts"][0]["speaker_id"] is None


def test_gemini_failure_keeps_successful_transcript():
    class FailingAgent(Agent):
        def reply(self, _):
            raise AgentError("Gemini hết quota.")

    agent = FailingAgent()
    service = AudioAnalysisService(transcriber=lambda _, mid: [fixture_segment(mid)],
                                   agent_factory=lambda _: agent)
    result = service.analyze(b"fixture", "demo", invoke_llm=True)
    assert result.assistant_status == "failed" and len(result.transcripts) == 1
    assert agent.closed


def test_no_implicit_llm_and_no_llm_on_silence():
    def unexpected(_):
        raise AssertionError("Must not create an LLM client")

    for transcripts, invoke in [([fixture_segment("demo")], False), ([], True)]:
        service = AudioAnalysisService(transcriber=lambda *_: transcripts, agent_factory=unexpected)
        assert service.analyze(b"fixture", "demo", invoke_llm=invoke).assistant_response is None


def test_http_rejects_wrong_format_corrupt_audio_and_naive_wall_time():
    client = TestClient(create_app())
    url = "/api/meetings/demo/analyze-audio"
    assert client.post(url, content=b"x", headers={"Content-Type": "audio/mpeg"}).status_code == 415
    assert client.post(url, content=b"x", headers={"Content-Type": "audio/wav"}).status_code == 400
    service = AudioAnalysisService(transcriber=lambda *_: [])
    try:
        service.analyze(b"x", "demo", meeting_started_at=datetime(2026, 11, 2))
    except ValueError as exc:
        assert "múi giờ" in str(exc)
    else:
        raise AssertionError("Naive timestamp must be rejected")


def test_large_upload_is_seekable_on_disk_and_closed_after_analysis():
    received = []

    def transcribe(stream, mid):
        stream.seek(0, 2)
        received.append((stream, stream.tell()))
        stream.seek(-1, 2)
        assert stream.read(1) == b"z"
        return [fixture_segment(mid)]

    settings = AudioSettings(upload_memory_bytes=1024)
    service = AudioAnalysisService(transcriber=transcribe, audio_settings=settings)
    client = TestClient(create_app(audio_service=service))
    data = b"z" * (24 * 1024**2 + 1)
    response = client.post("/api/meetings/long/analyze-audio", content=data,
                           headers={"Content-Type": "audio/wav"})
    assert response.status_code == 200
    assert received[0][1] == len(data) and received[0][0].closed
    limits = client.get("/api/audio-limits").json()
    assert limits["max_duration_seconds"] is None
    assert limits["max_upload_bytes"] == 2 * 1024**3


def test_configured_upload_budget_rejects_before_asr():
    def unexpected(*_):
        raise AssertionError("Over-budget uploads must not reach ASR")

    service = AudioAnalysisService(transcriber=unexpected,
                                   audio_settings=AudioSettings(max_upload_bytes=64))
    client = TestClient(create_app(audio_service=service))
    response = client.post("/api/meetings/long/analyze-audio", content=b"x" * 65,
                           headers={"Content-Type": "audio/wav"})
    assert response.status_code == 413


def test_audio_limits_do_not_publish_internal_executable_paths():
    settings = AudioSettings(
        ffmpeg_executable="C:/server/private/ffmpeg.exe",
        ffprobe_executable="C:/server/private/ffprobe.exe",
    )
    client = TestClient(create_app(audio_service=AudioAnalysisService(audio_settings=settings)))
    limits = client.get("/api/audio-limits").json()
    assert set(limits) == {
        "max_upload_bytes", "max_duration_seconds", "read_block_seconds", "upload_memory_bytes",
    }
