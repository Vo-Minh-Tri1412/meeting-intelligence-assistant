import json

import httpx
import pytest

from meeting_api import transcript_job
from meeting_api.orchestration import audio_analysis
from meeting_intelligence.adapters.llm.providers import deepseek
from meeting_intelligence.settings import AgentSettings


@pytest.fixture
def deepseek_api(monkeypatch):
    settings = AgentSettings(
        _env_file=None,
        deepseek_api_key="fixture-deepseek-key",
        gemini_api_key="fixture-gemini-key",
        fast_llm_provider="deepseek",
        fast_llm_model="deepseek-flash",
        fast_llm_effort="none",
        deep_llm_provider="deepseek",
        deep_llm_model="deepseek-flash",
        deep_llm_effort="high",
    )
    requests = []
    result = {"status": 200, "answer": {
        "result": "no_change", "summary": "No tasks.", "proposals": [],
    }}

    def respond(request):
        assert request.url == "https://api.deepseek.com/responses"
        assert request.headers["Authorization"] == "Bearer fixture-deepseek-key"
        requests.append(json.loads(request.content))
        if result["status"] != 200:
            return httpx.Response(result["status"], text="Sensitive upstream detail")
        return httpx.Response(200, json={
            "id": "resp-fixture",
            "status": "completed",
            "output": [
                {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "Private"}]},
                {"type": "message", "content": [
                    {"type": "output_text", "text": json.dumps(result["answer"])},
                ]},
            ],
        })

    client = httpx.Client
    monkeypatch.setattr(audio_analysis, "AgentSettings", lambda: settings)
    monkeypatch.setattr(deepseek.httpx, "Client", lambda **kwargs: client(
        transport=httpx.MockTransport(respond), **kwargs,
    ))
    return requests, result


@pytest.mark.parametrize("profile,effort", [("fast", "none"), ("deep", "high")])
def test_default_worker_uses_flash_for_both_profiles(deepseek_api, profile, effort):
    requests, _ = deepseek_api
    result = transcript_job.analyze_transcript_payload({
        "rawText": "Linh: No new tasks.", "profile": profile, "analysisMode": "live",
    })
    assert result.assistant_status == "completed"
    assert result.llm_provider == "deepseek"
    assert result.llm_response_id == "resp-fixture"
    assert result.gemini_response_id is None
    assert result.thought_summary is None
    request, = requests
    assert request["model"] == "deepseek-flash"
    assert request["reasoning"] == {"effort": effort}
    assert request["text"]["format"]["type"] == "json_schema"
    assert request["text"]["format"]["name"] == "LlmLiveProposalEnvelope"


def test_recap_uses_fast_and_retains_the_live_schema(deepseek_api):
    requests, result = deepseek_api
    result["answer"] = {"topics": [], "current_topic": None}
    result = transcript_job.analyze_insights_payload({"analysisMode": "live_recap"})
    assert result["status"] == "completed"
    request, = requests
    assert request["reasoning"] == {"effort": "none"}
    assert request["text"]["format"]["name"] == "LiveRecap"


def test_deepseek_auth_error_preserves_transcript_and_hides_upstream_body(deepseek_api):
    _, result = deepseek_api
    result["status"] = 401
    output = transcript_job.analyze_transcript_payload({"rawText": "Linh: No new tasks."})
    assert output.assistant_status == "failed"
    assert output.transcripts
    assert "DeepSeek API key authentication failed" in output.assistant_error
    assert "Sensitive upstream detail" not in output.assistant_error
