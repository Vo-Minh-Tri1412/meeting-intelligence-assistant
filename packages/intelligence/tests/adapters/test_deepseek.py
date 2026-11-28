import json

import httpx
import pytest

from meeting_api import transcript_job
from meeting_api.orchestration import audio_analysis
from meeting_intelligence.adapters.llm.providers import deepseek
from meeting_intelligence.settings import AgentSettings


@pytest.fixture
def deepseek_api(monkeypatch):
    for name in (
        "DEEPSEEK_MAX_OUTPUT_TOKENS",
        "DEEPSEEK_FAST_MAX_OUTPUT_TOKENS",
        "DEEPSEEK_DEEP_MAX_OUTPUT_TOKENS",
    ):
        monkeypatch.delenv(name, raising=False)

    def settings():
        return AgentSettings(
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
        if reason := result.get("incomplete_reason"):
            return httpx.Response(200, json={
                "status": "incomplete", "incomplete_details": {"reason": reason},
                "output": [
                    {"type": "message", "content": [
                        {"type": "output_text", "text": '{"result":'},
                    ]},
                ],
            })
        raw_outputs = result.get("raw_outputs", [])
        text = raw_outputs.pop(0) if raw_outputs else json.dumps(result["answer"])
        return httpx.Response(200, json={
            "id": "resp-fixture" if len(requests) == 1 else "resp-retry",
            "status": "completed",
            "output": [
                {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "Private"}]},
                {"type": "message", "content": [
                    {"type": "output_text", "text": text},
                ]},
            ],
        })

    client = httpx.Client
    monkeypatch.setattr(audio_analysis, "AgentSettings", settings)
    monkeypatch.setattr(deepseek.httpx, "Client", lambda **kwargs: client(
        transport=httpx.MockTransport(respond), **kwargs,
    ))
    return requests, result


@pytest.mark.parametrize("profile,effort,max_tokens", [("fast", "none", 4096), ("deep", "high", 8192)])
def test_worker_sends_profile_specific_effort_and_token_limit(deepseek_api, profile, effort, max_tokens):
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
    assert request["max_output_tokens"] == max_tokens
    assert request["text"]["format"]["type"] == "json_schema"
    assert request["text"]["format"]["name"] == "LlmLiveProposalEnvelope"


def test_incremental_background_is_labeled_separately_and_the_budget_error_is_local(deepseek_api):
    requests, _ = deepseek_api
    payload = {
        "rawText": "Linh: Confirm the deadline.",
        "profile": "fast",
        "analysisMode": "live",
        "contextSegments": [{"text": "Earlier revision of the plan.", "speaker_id": None}],
    }
    result = transcript_job.analyze_transcript_payload(payload)
    assert result.assistant_status == "completed"
    assert [segment.text for segment in result.transcripts] == ["Confirm the deadline."]
    request, = requests
    body = json.loads(request["input"][request["input"].index("{"):])
    assert body["preceding_context"] == payload["contextSegments"]
    assert "cite those new segment IDs" in request["input"]

    result = transcript_job.analyze_transcript_payload({**payload, "rawText": "Linh: " + "x" * 60000})
    assert result.assistant_status == "failed"
    assert result.assistant_error_code == "input_budget_exceeded"
    assert len(requests) == 1


def test_deepseek_live_pending_context_has_typed_updates_and_requires_fresh_revisions(deepseek_api):
    requests, replies = deepseek_api
    candidates = [{"card_id": "live-demo", "version": 2, "title": "Demo", "operation": "create_task"}]
    replies["answer"].update(draft_updates=[{
        "card_id": "live-demo", "changes": {"title": "Demo cập nhật"},
        "source_refs": [{"segment_id": "new", "revision": 1}],
    }])
    result = transcript_job.analyze_transcript_payload({
        "analysisMode": "live", "profile": "fast", "pendingCards": candidates,
        "segments": [{"segment_id": "new", "revision": 2, "text": "Đổi tên đề xuất demo."}],
    })
    request, = requests
    assert request["text"]["format"]["name"] == "LlmLiveDraftEnvelope"
    assert json.loads(request["input"][request["input"].index("{"):])["pending_cards"] == candidates
    assert result.draft_updates == []
    assert result.draft_context_stats["updates_rejected"] == 1


def test_budget_on_provider_retry_is_not_reported_as_an_unsent_request(deepseek_api):
    requests, fixture = deepseek_api
    payload = {"rawText": "Linh: x", "profile": "fast", "analysisMode": "live"}
    first = transcript_job.analyze_transcript_payload(payload)
    assert first.assistant_status == "completed"
    initial_chars = len(requests[0]["input"]) + len(requests[0]["instructions"])
    fixture["raw_outputs"] = ["{"]
    result = transcript_job.analyze_transcript_payload({
        **payload,
        "rawText": payload["rawText"] + "x" * (59950 - initial_chars),
    })
    assert result.assistant_status == "failed"
    assert "input character budget" in result.assistant_error
    assert result.assistant_error_code is None
    assert len(requests) == 2


@pytest.mark.parametrize(("overrides", "expected"), [
    ({}, (2048, 2048)),
    ({"DEEPSEEK_DEEP_MAX_OUTPUT_TOKENS": "12000"}, (2048, 12000)),
    (
        {"DEEPSEEK_FAST_MAX_OUTPUT_TOKENS": "3072", "DEEPSEEK_DEEP_MAX_OUTPUT_TOKENS": "12000"},
        (3072, 12000),
    ),
])
def test_profile_token_overrides_take_precedence_over_shared_limit(
    deepseek_api, monkeypatch, overrides, expected,
):
    requests, _ = deepseek_api
    monkeypatch.setenv("DEEPSEEK_MAX_OUTPUT_TOKENS", "2048")
    for name, value in overrides.items():
        monkeypatch.setenv(name, value)

    for profile in ("fast", "deep"):
        result = transcript_job.analyze_transcript_payload({
            "rawText": "Linh: No new tasks.", "profile": profile, "analysisMode": "live",
        })
        assert result.assistant_status == "completed"

    assert tuple(request["max_output_tokens"] for request in requests) == expected


@pytest.mark.parametrize("mode,schema,answer", [
    ("live_recap", "LiveRecap", {"topics": [], "current_topic": None}),
    ("final_recap", "LiveRecap", {"topics": [], "current_topic": None}),
    ("project_advice", "ProjectAdvice", {"kind": "answer", "answer": "Review the report."}),
])
def test_live_insights_use_the_deepseek_model_with_their_own_schemas(deepseek_api, mode, schema, answer):
    requests, fixture = deepseek_api
    fixture["answer"] = answer
    live_recap = [{"title": "Timeline", "summary": "The team discussed the deadline."}]
    result = transcript_job.analyze_insights_payload({"analysisMode": mode, "liveRecap": live_recap})
    assert result["status"] == "completed"
    request, = requests
    assert request["model"] == "deepseek-flash"
    assert request["reasoning"] == {"effort": "none"}
    assert request["max_output_tokens"] == 4096
    assert request["text"]["format"]["name"] == schema
    if mode == "final_recap":
        assert json.loads(request["input"])["liveRecap"] == live_recap
        assert "only as a checklist" in request["instructions"]
    else:
        assert "liveRecap" not in json.loads(request["input"])


def test_deepseek_auth_error_preserves_transcript_and_hides_upstream_body(deepseek_api):
    requests, result = deepseek_api
    result["status"] = 401
    output = transcript_job.analyze_transcript_payload({"rawText": "Linh: No new tasks."})
    assert output.assistant_status == "failed"
    assert output.transcripts
    assert "DeepSeek API key authentication failed" in output.assistant_error
    assert "Sensitive upstream detail" not in output.assistant_error
    assert len(requests) == 1


@pytest.mark.parametrize("invalid_output", ['{"result":"truncated-for-test"', " ", '{"summary":"missing result"}'])
def test_invalid_structured_result_is_regenerated_once(deepseek_api, invalid_output):
    requests, result = deepseek_api
    result["raw_outputs"] = [invalid_output]
    output = transcript_job.analyze_transcript_payload({
        "rawText": "Linh: No new tasks.", "profile": "fast", "analysisMode": "live",
    })
    assert output.assistant_status == "completed"
    assert output.llm_response_id == "resp-retry"
    first, second = requests
    assert first["input"] == second["input"]
    assert first["text"] == second["text"]
    assert first["reasoning"] == second["reasoning"]
    assert first["max_output_tokens"] == second["max_output_tokens"] == 4096
    assert second["instructions"] == first["instructions"] + deepseek.JSON_RETRY_INSTRUCTION
    assert "truncated-for-test" not in second["instructions"]


def test_second_invalid_result_reports_failure_and_preserves_transcript(deepseek_api):
    requests, result = deepseek_api
    result["raw_outputs"] = ['{"result":', '{"result":"no_change","summary":']
    output = transcript_job.analyze_transcript_payload({
        "rawText": "Linh: No new tasks.", "profile": "fast", "analysisMode": "live",
    })
    assert output.assistant_status == "failed"
    assert output.transcripts
    assert output.proposal_batch is None
    assert "after one retry" in output.assistant_error
    assert len(requests) == 2


def test_recap_regenerates_invalid_schema(deepseek_api):
    requests, result = deepseek_api
    result["raw_outputs"] = ['{"topics":null}']
    result["answer"] = {"topics": [], "current_topic": None}
    output = transcript_job.analyze_insights_payload({"analysisMode": "live_recap"})
    assert output["status"] == "completed"
    assert len(requests) == 2


@pytest.mark.parametrize("reason,message", [
    ("max_output_tokens", "reached the 8192-token output limit"),
    ("content_filter", "filtered the response"),
])
def test_incomplete_response_reports_upstream_reason_without_retrying(deepseek_api, reason, message):
    requests, result = deepseek_api
    result["incomplete_reason"] = reason
    output = transcript_job.analyze_transcript_payload({"rawText": "Linh: No new tasks."})
    assert output.assistant_status == "failed"
    assert message in output.assistant_error
    assert len(requests) == 1
