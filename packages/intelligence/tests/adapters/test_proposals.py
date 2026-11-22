"""Test structured proposal analyzer, thought extraction, and canonical v0.1 validation."""

import json
from datetime import datetime

import httpx
import pytest
from google import genai

from meeting_api.transcript_job import analyze_transcript_payload, parse_transcript_input
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.adapters.llm.providers.proposals import GeminiProposalAnalyzer
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings

FIXTURE_KEY = "fixture-key-not-a-real-credential"


def structured_http_response(envelope_dict: dict, thought: str | None = None, finish: str = "STOP"):
    parts = []
    if thought is not None:
        parts.append({"text": thought, "thought": True})
    parts.append({"text": json.dumps(envelope_dict, ensure_ascii=False), "thoughtSignature": "YWJj"})
    return {
        "candidates": [
            {
                "content": {"role": "model", "parts": parts},
                "finishReason": finish,
            }
        ]
    }


def make_analyzer(monkeypatch, replies, profile="fast", retry_delays=(0.0, 0.0), **settings_overrides):
    requests = []
    urls = []
    real_client = genai.Client

    def handle(request):
        urls.append(str(request.url))
        requests.append(json.loads(request.content))
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    def client_factory(**kwargs):
        kwargs["http_options"].client_args = {"transport": httpx.MockTransport(handle)}
        return real_client(**kwargs)

    monkeypatch.setattr(genai, "Client", client_factory)
    settings = AgentSettings(_env_file=None, gemini_api_key=FIXTURE_KEY, **settings_overrides)
    analyzer = GeminiProposalAnalyzer(settings, profile, retry_delays=retry_delays)
    analyzer._test_urls = urls
    return analyzer, requests


@pytest.mark.parametrize(
    ("status", "message", "attempts"),
    [(401, "authentication failed", 1), (403, "lacks permission", 1),
     (404, "unavailable", 1), (429, "quota", 1), (503, "HTTP 503", 3), (504, "HTTP 504", 3),
     (httpx.ReadTimeout, "timed out", 3), (httpx.ConnectError, "Unable to reach Gemini API", 3)],
)
def test_live_worker_preserves_transcript_for_provider_errors(monkeypatch, status, message, attempts):
    replies = [
        httpx.Response(status, json={"error": {"code": status, "message": "fixture"}})
        if isinstance(status, int) else status("fixture")
        for _ in range(attempts)
    ]
    analyzer, requests = make_analyzer(monkeypatch, replies)
    out = analyze_transcript_payload(
        {"profile": "fast", "analysisMode": "live", "rawText": "Linh: Gửi báo cáo."},
        agent_factory=lambda _: analyzer,
    )
    assert out.assistant_status == "failed"
    assert message in out.assistant_error
    assert out.transcripts[0].text == "Gửi báo cáo."
    assert out.proposal_batch is None
    assert out.technical_suggestions == []
    assert len(requests) == attempts


def test_missing_gemini_key_preserves_live_transcript():
    settings = AgentSettings(_env_file=None, gemini_api_key=None, fast_llm_api_key=None)
    out = analyze_transcript_payload(
        {"profile": "fast", "analysisMode": "live", "rawText": "Linh: Gửi báo cáo."},
        agent_factory=lambda profile: GeminiProposalAnalyzer(settings, profile),
    )
    assert out.assistant_status == "failed"
    assert "Missing Gemini API key" in out.assistant_error
    assert out.transcripts[0].text == "Gửi báo cáo."
    assert out.proposal_batch is None


def test_live_prompt_converts_transport_timestamps_to_meeting_timezone(monkeypatch):
    analyzer, requests = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response({
        "result": "no_change", "summary": "No action", "proposals": [], "technical_suggestions": [],
    }))])
    result = analyze_transcript_payload({
        "analysisMode": "live", "profile": "fast", "meetingStartedAt": "2026-11-22T17:30:00Z",
        "rawText": "[00:00:10] Linh: Gửi báo cáo ngày mai.",
    }, agent_factory=lambda _: analyzer)
    prompt = requests[0]["contents"][0]["parts"][0]["text"]
    assert result.assistant_status == "completed"
    assert '"meeting_started_at":"2026-11-23T00:30:00+07:00"' in prompt
    assert '"utterance_at":"2026-11-23T00:30:10+07:00"' in prompt


def test_live_advice_filters_unknown_references_and_keeps_proposal_contract(monkeypatch):
    suggestion = {
        "observation": "Gemini responded with HTTP 404.",
        "next_step": "Check the configured profile's model name.",
        "runbook_id": "gemini-model-access",
        "segment_id": "issue",
    }
    analyzer, requests = make_analyzer(monkeypatch, [
        httpx.Response(200, json=structured_http_response({
            "result": "no_change",
            "summary": "Deployment troubleshooting",
            "technical_suggestions": [
                suggestion,
                {**suggestion, "runbook_id": "made-up"},
                {**suggestion, "segment_id": "invented"},
                suggestion,
                {"runbook_id": "gemini-model-access"},
            ],
        })),
    ])
    out = analyze_transcript_payload(
        {"profile": "fast", "analysisMode": "live", "segments": [
            {"segment_id": "issue", "text": "Gemini báo lỗi 404."},
        ]},
        agent_factory=lambda _: analyzer,
    )
    assert out.assistant_status == "completed"
    assert out.proposal_batch.proposals == []
    assert len(out.technical_suggestions) == 1
    assert out.technical_suggestions[0].runbook_title == "Gemini model and API access"
    assert "deployment_runbook" in json.dumps(requests[0])
    assert "technical_suggestions" in requests[0]["generationConfig"]["responseSchema"]["properties"]


def test_ordinary_transcript_analysis_omits_the_live_runbook(monkeypatch):
    analyzer, requests = make_analyzer(monkeypatch, [
        httpx.Response(200, json=structured_http_response({
            "result": "no_change", "summary": "Status update",
        })),
    ])
    out = analyze_transcript_payload({"rawText": "No new work."}, agent_factory=lambda _: analyzer)
    assert out.assistant_status == "completed"
    assert "technical_suggestions" not in out.model_dump()
    assert "deployment_runbook" not in json.dumps(requests[0])


def test_oversize_live_input_keeps_transcript_without_calling_provider(monkeypatch):
    analyzer, requests = make_analyzer(monkeypatch, [])
    text = "Nội dung dài. " * 5000
    out = analyze_transcript_payload(
        {"analysisMode": "live", "rawText": text},
        agent_factory=lambda _: analyzer,
    )
    assert out.assistant_status == "failed"
    assert "input character budget" in out.assistant_error
    assert out.transcripts[0].text == text.strip()
    assert not requests


def test_structured_analyzer_extracts_thought_summary_and_validates_six_operations(monkeypatch):
    envelope = {
        "result": "proposals",
        "summary": "Team assigned MVP deployment to Tri, updated existing API task, and scheduled a demo.",
        "proposals": [
            {
                "proposal_id": "prop-1",
                "operation": "create_task",
                "title": "Deploy MVP to Azure VM",
                "owner": "Tri",
                "deadline": "2026-11-10T23:59:00+07:00",
                "source_refs": [{"segment_id": "segment-000000", "revision": 1, "quote": "Tri deploy Azure truoc thu Ba."}],
                "missing_fields": [],
                "status": "ready",
            },
            {
                "proposal_id": "prop-2",
                "operation": "update_task",
                "target_id": "task-existing-1",
                "title": "Finalize ASR benchmark report",
                "deadline": "2026-11-12T17:00:00+07:00",
                "source_refs": [{"segment_id": "segment-000001", "revision": 2}],
                "missing_fields": [],
                "status": "ready",
            },
            {
                "proposal_id": "prop-3",
                "operation": "create_event",
                "title": "Sprint Review & Live Demo",
                "start": "2026-11-13T14:00:00+07:00",
                "end": "2026-11-13T15:00:00+07:00",
                "participants": ["Tri", "Quan"],
                "location": "Google Meet",
                "source_refs": [{"segment_id": "segment-000001", "revision": 2}],
                "missing_fields": [],
                "status": "ready",
            },
            {
                "proposal_id": "prop-4",
                "operation": "cancel_event",
                "target_id": "unknown-event-id",
                "title": "Cancel Friday standup",
                "source_refs": [{"segment_id": "segment-000001", "revision": 2}],
                "missing_fields": [],
                "status": "ready",
            },
        ],
        "questions": [],
    }
    analyzer, requests = make_analyzer(
        monkeypatch,
        [
            httpx.Response(
                200,
                json=structured_http_response(
                    envelope,
                    thought="1. Identify utterance timestamps.\n2. Reconcile owner and check workspace_context.",
                ),
            )
        ],
        profile="deep",
    )
    transcripts = [
        TranscriptSegment(
            meeting_id="m-1",
            segment_id="segment-000000",
            sequence=0,
            revision=1,
            start_ms=0,
            end_ms=3000,
            speaker_id="Speaker A",
            text="Tri deploy Azure truoc thu Ba.",
            is_final=True,
        ),
        TranscriptSegment(
            meeting_id="m-1",
            segment_id="segment-000001",
            sequence=1,
            revision=3,
            start_ms=3000,
            end_ms=7000,
            speaker_id="Speaker B",
            text="Doi han bao cao sang thu Nam, hop demo thu Sau 2h-3h chieu, huy lich cu.",
            is_final=True,
        ),
    ]
    try:
        out = analyzer.analyze_meeting(
            meeting_id="m-1",
            transcripts=transcripts,
            dialogue=[seg.model_dump() for seg in transcripts],
            meeting_started_at=datetime.fromisoformat("2026-11-07T09:00:00+07:00"),
            workspace_context={"tasks": [{"id": "task-existing-1"}], "events": []},
        )
        config = requests[0]["generationConfig"]
        assert config["thinkingConfig"].get("includeThoughts", config["thinkingConfig"].get("include_thoughts")) is True
        assert config["thinkingConfig"]["thinking_level"] == "HIGH"
        assert config["responseMimeType"] == "application/json"
        assert "responseSchema" in config

        assert "Reconcile owner" in (out.thought_summary or "")
        assert out.proposal_batch.result == "proposals"
        assert len(out.proposal_batch.proposals) == 4
        # Authoritative segment revision (3) overrides LLM's guessed revision (2)
        assert out.proposal_batch.proposals[1].source_refs[0].revision == 3
        # Unknown target_id is automatically downgraded to needs_clarification
        assert out.proposal_batch.proposals[3].status == "needs_clarification"
        assert "target_id" in out.proposal_batch.proposals[3].missing_fields
        assert "Deploy MVP to Azure VM" in out.markdown_response
    finally:
        analyzer.close()


def test_event_with_inverted_start_end_is_flagged_for_clarification(monkeypatch):
    envelope = {
        "result": "proposals",
        "summary": "Proposed meeting has inverted timestamps.",
        "proposals": [
            {
                "proposal_id": "p-inv",
                "operation": "create_event",
                "title": "Inverted Sync",
                "start": "2026-11-10T16:00:00+07:00",
                "end": "2026-11-10T15:00:00+07:00",
                "source_refs": [{"segment_id": "segment-000000"}],
                "missing_fields": [],
                "status": "ready",
            }
        ],
        "questions": ["Please confirm the end time of Inverted Sync."],
    }
    analyzer, _ = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response(envelope))])
    try:
        payload = {
            "meetingId": "lab-1",
            "profile": "fast",
            "rawText": "[00:05] Minh: Let's schedule Inverted Sync.",
        }
        res = analyze_transcript_payload(payload, agent_factory=lambda _: analyzer)
        assert res.assistant_status == "completed"
        assert res.proposal_batch is not None
        assert res.proposal_batch.result == "needs_clarification"
        draft = res.proposal_batch.proposals[0]
        assert draft.status == "needs_clarification"
        assert "end_after_start" in draft.missing_fields
    finally:
        analyzer.close()


def test_transcript_parser_handles_timestamps_speakers_and_malformed_llm_json(monkeypatch):
    segments = parse_transcript_input(
        "m-2",
        raw_text="[01:15] Tri: Prepare Azure VM.\nQuan: I will review the schema tomorrow.",
    )
    assert len(segments) == 2
    assert segments[0].start_ms == 75000
    assert segments[0].speaker_id == "Tri"
    assert segments[1].speaker_id == "Quan"

    analyzer, _ = make_analyzer(
        monkeypatch,
        [
            httpx.Response(
                200,
                json={"candidates": [{"content": {"role": "model", "parts": [{"text": "{not-json"}]}, "finishReason": "STOP"}]},
            )
        ],
    )
    with pytest.raises(AgentError, match="malformed"):
        analyzer.analyze_meeting(
            meeting_id="m-2",
            transcripts=segments,
            dialogue=[s.model_dump() for s in segments],
        )


def test_deep_profile_retries_non_lite_flash_with_high_thinking_and_never_falls_back_to_lite(monkeypatch):
    envelope = {
        "result": "proposals",
        "summary": "Assigned demo video to Hai Hien and slides to Quan and Long.",
        "proposals": [
            {
                "proposal_id": "prop-1",
                "operation": "create_task",
                "title": "Record system demo video",
                "owner": "Hải Hiên <cmm@gmail.com>",
                "deadline": "2026-11-07T23:59:59+07:00",
                "source_refs": [{"segment_id": "segment-000000", "revision": 1}],
                "missing_fields": [],
                "status": "ready",
            }
        ],
        "questions": [],
    }
    analyzer, requests = make_analyzer(
        monkeypatch,
        [
            httpx.Response(503, json={"error": {"code": 503, "message": "Service overloaded"}}),
            httpx.Response(200, json=structured_http_response(envelope, thought="Resolved Cơm Rang via project roster.")),
        ],
        profile="deep",
        retry_delays=(0.0, 0.0),
        deep_llm_model="gemini-3.1-flash-lite",  # Misconfigured lite profiles use the non-lite deep default.
    )
    segments = parse_transcript_input("m-proj", raw_text="[00:10] vmtriz234@gmail.com: Video demo Com Rang lam di ha.")
    try:
        out = analyzer.analyze_meeting(
            meeting_id="m-proj",
            transcripts=segments,
            dialogue=[s.model_dump() for s in segments],
            meeting_started_at=datetime.fromisoformat("2026-11-07T14:57:32+07:00"),
            workspace_context={
                "project": {
                    "id": "proj-1",
                    "name": "Meeting Intelligence Assistant",
                    "member_count": 4,
                    "members": [
                        {"name": "Hải Hiên", "email": "cmm@gmail.com", "aliases": "Cơm Rang", "role": "Demo"},
                        {"name": "Hoàng Long", "email": "long@gmail.com", "aliases": "Ông Long", "role": "Slides"},
                    ],
                },
                "tasks": [],
                "events": [],
            },
        )
        assert len(requests) == 2
        assert all("gemini-3.5-flash" in url and "lite" not in url for url in analyzer._test_urls)
        assert requests[1]["generationConfig"]["thinkingConfig"]["thinking_level"] == "HIGH"
        assert "Cơm Rang" in requests[1]["contents"][0]["parts"][0]["text"]
        assert out.proposal_batch.proposals[0].owner == "Hải Hiên <cmm@gmail.com>"
    finally:
        analyzer.close()
