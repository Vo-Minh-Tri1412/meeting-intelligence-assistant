"""Exercise the real SDK against a fake HTTP server; never call Google in pytest."""

import json

import httpx
import pytest
from google import genai

from meeting_intelligence.adapters.llm.providers.gemini import GeminiSession
from meeting_intelligence.application.agent import MeetingAgent
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings

FIXTURE_KEY = "fixture-key-not-a-real-credential"


def response(text="De xuat tao task.", finish="STOP"):
    return {
        "candidates": [{
            "content": {"role": "model", "parts": [{"text": text, "thoughtSignature": "YWJj"}]},
            "finishReason": finish,
        }],
    }


def make_agent(monkeypatch, replies, **settings_overrides):
    requests = []
    real_client = genai.Client

    def handle(request):
        requests.append(json.loads(request.content))
        return replies.pop(0)

    def client_factory(**kwargs):
        kwargs["http_options"].client_args = {"transport": httpx.MockTransport(handle)}
        return real_client(**kwargs)

    monkeypatch.setattr(genai, "Client", client_factory)
    settings = AgentSettings(_env_file=None, gemini_api_key=FIXTURE_KEY, **settings_overrides)
    return MeetingAgent(GeminiSession(settings)), requests


def test_multi_turn_keeps_model_content_and_reset_starts_a_fresh_session(monkeypatch):
    agent, requests = make_agent(monkeypatch, [
        httpx.Response(200, json=response()),
        httpx.Response(200, json=response("Da hieu thay doi.")),
        httpx.Response(200, json=response("Hoi thoai moi.")),
    ])
    try:
        agent.reply("Quan nop bao cao.")
        agent.reply("Doi nguoi phu trach thanh Thien.")
        assert [item["role"] for item in requests[1]["contents"]] == ["user", "model", "user"]
        assert requests[1]["contents"][1]["parts"][0]["thoughtSignature"] == "YWJj"
        config = requests[0]["generationConfig"]
        assert config["thinkingConfig"]["thinking_level"] == "LOW"
        assert config["maxOutputTokens"] == 4096
        assert "systemInstruction" in requests[0]
        assert "tools" not in requests[0]
        agent.reset()
        agent.reply("Xin chao.")
        assert len(requests[2]["contents"]) == 1
    finally:
        agent.close()


@pytest.mark.parametrize("code", [400, 401, 403, 404, 429, 503])
def test_provider_failure_does_not_leak_payload_retry_or_consume_history(monkeypatch, code):
    agent, requests = make_agent(monkeypatch, [
        httpx.Response(code, json={"error": {"code": code, "message": FIXTURE_KEY}}),
        httpx.Response(200, json=response()),
    ])
    try:
        with pytest.raises(AgentError) as error:
            agent.reply("Request that fails.")
        assert FIXTURE_KEY not in str(error.value)
        assert len(requests) == 1
        agent.reply("Request that succeeds.")
        assert len(requests[1]["contents"]) == 1
    finally:
        agent.close()


@pytest.mark.parametrize("payload", [response(""), response("Partial", "MAX_TOKENS"), {}])
def test_invalid_response_is_not_accepted_as_conversation_history(monkeypatch, payload):
    agent, requests = make_agent(monkeypatch, [
        httpx.Response(200, json=payload), httpx.Response(200, json=response()),
    ])
    try:
        with pytest.raises(AgentError):
            agent.reply("Invalid response.")
        agent.reply("Try again.")
        assert len(requests[1]["contents"]) == 1
    finally:
        agent.close()


def test_oversized_context_is_rejected_before_network_access(monkeypatch):
    agent, requests = make_agent(monkeypatch, [], gemini_max_history_chars=2000)
    try:
        with pytest.raises(AgentError, match="/reset"):
            agent.reply("x" * 3000)
        assert requests == []
    finally:
        agent.close()


def test_network_error_is_actionable_without_leaking_request(monkeypatch):
    def fail(**kwargs):
        raise httpx.ConnectError(FIXTURE_KEY)

    session = GeminiSession(AgentSettings(_env_file=None, gemini_api_key=FIXTURE_KEY))
    monkeypatch.setattr(session._client.models, "generate_content", fail)
    try:
        with pytest.raises(AgentError) as error:
            session.send_message("Hello")
        assert FIXTURE_KEY not in str(error.value)
    finally:
        session.close()
