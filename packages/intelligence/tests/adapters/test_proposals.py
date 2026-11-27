"""Test structured proposal analyzer, thought extraction, and canonical v0.1 validation."""

import json
from datetime import datetime

import httpx
import pytest
from google import genai

from meeting_api.transcript_job import (
    analyze_insights_payload,
    analyze_transcript_payload,
    parse_transcript_input,
)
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


def test_gemini_only_accepts_pending_ids_sent_after_context_is_trimmed(monkeypatch):
    def update(card_id, segment_id, revision=1):
        return {"card_id": card_id, "changes": {"owner": "Linh"}, "source_refs": [
            {"segment_id": segment_id, "revision": revision},
        ]}

    raw = structured_http_response({
        "result": "proposals", "summary": "Reassign the draft.", "proposals": [],
        "draft_updates": [update("live-valid", "new", 2), update("live-trimmed", "new", 2), update("live-other", "old")],
    })
    raw["usageMetadata"] = {"promptTokenCount": 178}
    analyzer, requests = make_analyzer(monkeypatch, [httpx.Response(200, json=raw)])
    result = analyze_transcript_payload({
        "meetingId": "m", "analysisMode": "live", "profile": "fast", "contextSegments": [],
        "segments": [{"segment_id": "new", "revision": 2, "text": "Giao việc đó cho Linh."}],
        "pendingCards": [
            {"card_id": "live-valid", "title": "Việc cũ", "excerpt": "á" * 900},
            {"card_id": "live-other", "title": "Việc khác"},
            {"card_id": "live-trimmed", "title": "Ngân sách", "description": "á" * 1200},
        ],
    }, agent_factory=lambda _: analyzer)
    request, = requests
    prompt = request["contents"][0]["parts"][0]["text"]
    body = json.loads(prompt[prompt.index("{"):])
    assert [card["card_id"] for card in body["pending_cards"]] == ["live-valid", "live-other"]
    assert "excerpt" not in body["pending_cards"][0]
    assert "draft_updates" in request["generationConfig"]["responseSchema"]["properties"]
    assert result.draft_updates == [update("live-valid", "new", 2)]
    assert result.draft_context_stats == {"candidates_sent": 2, "context_cuts": 2, "updates_rejected": 2}
    assert result.llm_input_tokens == 178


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


def test_project_advice_sends_the_complete_spoken_question_to_gemini(monkeypatch):
    question = "hãy phân tích xem nên cải thiện phụ đề hay làm hỏi đáp trước?"
    answer = {
        "kind": "answer",
        "answer": "Nhóm có thể đo độ trễ trước rồi quyết định.",
        "directions": [{"title": "Phụ đề", "rationale": "Đây là vấn đề đã được nêu.", "first_step": "Đo độ trễ."}],
    }
    analyzer, requests = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response(answer))])
    result = analyze_insights_payload({
        "analysisMode": "project_advice", "question": question,
        "segments": [{"id": "segment-1", "text": "Phụ đề chậm khi có hai người nói."}],
        "workspaceContext": {"private_note": "do not include"},
    }, agent_factory=lambda _: analyzer)
    assert result == {"status": "completed", "output": answer}
    request = requests[0]
    prompt = json.loads(request["contents"][0]["parts"][0]["text"])
    assert prompt["question"] == question
    assert "workspaceContext" not in prompt
    assert "documentEvidence" not in prompt
    assert "directions" in request["generationConfig"]["responseSchema"]["properties"]
    assert "source_ids" not in request["generationConfig"]["responseSchema"]["properties"]


def test_project_document_advice_passes_evidence_and_requests_source_ids(monkeypatch):
    answer = {"kind": "answer", "answer": "Bắt đầu thứ Sáu.", "directions": [], "source_ids": ["doc-chunk-1"]}
    analyzer, requests = make_analyzer(
        monkeypatch, [httpx.Response(200, json=structured_http_response(answer))]
    )
    evidence = [{"id": "doc-chunk-1", "name": "Kế hoạch.pdf", "kind": "page",
                 "start": 2, "end": 2, "text": "Kiểm thử bắt đầu thứ Sáu."}]
    result = analyze_insights_payload({
        "analysisMode": "project_advice", "question": "Theo tài liệu, khi nào kiểm thử?",
        "documentEvidence": evidence,
    }, agent_factory=lambda _: analyzer)

    assert result == {"status": "completed", "output": answer}
    request, = requests
    prompt = json.loads(request["contents"][0]["parts"][0]["text"])
    assert prompt["documentEvidence"] == evidence
    assert "source_ids" in request["generationConfig"]["responseSchema"]["required"]


def test_live_recap_has_its_own_schema_and_rejects_invalid_output(monkeypatch):
    recap = {"topics": [
        {"title": "Độ trễ phụ đề", "summary": "Nhóm so sánh hai cách hiển thị.", "source_ids": ["s1"]},
    ], "current_topic": None}
    payload = {"analysisMode": "live_recap", "segments": [{"id": "s1", "text": "Nhóm so sánh hai cách hiển thị."}]}
    analyzer, requests = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response(recap))])
    assert analyze_insights_payload(payload, agent_factory=lambda _: analyzer) == {
        "status": "completed",
        "output": {**recap, "completed_agenda": [], "coaching": None},
    }
    assert {"topics", "completed_agenda", "coaching"} <= set(
        requests[0]["generationConfig"]["responseSchema"]["properties"]
    )

    monkeypatch.undo()
    analyzer, _ = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response({"topics": [{}]}))])
    assert analyze_insights_payload(payload, agent_factory=lambda _: analyzer) == {"status": "failed"}


def test_live_recap_preserves_agenda_and_coaching_evidence(monkeypatch):
    agenda = [{"id": "agenda-1", "title": "Subtitle latency"}]
    recap = {
        "topics": [{"title": "Subtitles", "summary": "Agreed to measure latency.", "source_ids": ["s1"]}],
        "current_topic": "Latency measurement",
        "completed_agenda": [{"item_id": "agenda-1", "source_ids": ["s1"]}],
        "coaching": {"text": "Who will measure latency?", "source_id": "s1"},
    }
    payload = {
        "analysisMode": "live_recap",
        "agenda": agenda,
        "segments": [{"id": "s1", "text": "Agreed to measure latency."}],
    }
    analyzer, requests = make_analyzer(monkeypatch, [httpx.Response(200, json=structured_http_response(recap))])
    assert analyze_insights_payload(payload, agent_factory=lambda _: analyzer) == {
        "status": "completed", "output": recap,
    }
    prompt = json.loads(requests[0]["contents"][0]["parts"][0]["text"])
    assert prompt["agenda"] == agenda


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
            httpx.Response(503, json={"error": {"code": 503, "status": "UNAVAILABLE", "message": "Service overloaded"}}),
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


def test_multitrack_s01_snapshot_contract_parses_into_gemini_proposal_analyzer(monkeypatch):
    snapshot_payload = {
        "request_id": "req-window-001",
        "window": {"start_ms": 0, "end_ms": 20000},
        "overlap_policy": "PRESERVE_INDEPENDENT_UTTERANCES",
        "meeting_id": "22222222-2222-4222-8222-222222222222",
        "namespace": "streaming_s01",
        "policy": "INCLUDE_PARTIAL",
        "status": "PARTIAL",
        "coverage": [
            {
                "turn_id": "turn-1",
                "track_id": "track-host",
                "recording_epoch": 0,
                "saved_source_end": 96000,
                "processed_source_end": 96000,
                "status": "RUNNING",
                "persisted_samples": 96000,
                "vad_processed_samples": 96000,
                "s01_accounted_samples": 96000,
                "finalized_samples": 48000,
                "processing_watermark": 1000,
                "clock_status": "VALIDATED_RELATIVE",
                "start_ms": 0,
                "end_ms": 2000,
                "gaps": [
                    {
                        "status": "MISSING_AUDIO",
                        "start": 48000,
                        "end": 64000,
                        "source_sample_start": 48000,
                        "source_sample_end": 64000,
                        "start_ms": 1000,
                        "end_ms": 1333,
                    }
                ],
                "covered": False,
            }
        ],
        "segments": [
            {
                "meeting_id": "22222222-2222-4222-8222-222222222222",
                "namespace": "streaming_s01",
                "track_id": "track-host",
                "participant_id": "host@example.com",
                "recording_epoch": 0,
                "turn_id": "turn-1",
                "segment_id": "track-host:0",
                "revision": 3,
                "status": "FINAL",
                "text": "Tri chot bao cao ASR truoc thu Sau.",
                "disposition": "CURRENT",
                "superseded_by": None,
                "source_sample_start": 0,
                "source_sample_end": 48000,
                "source_sample_rate": 48000,
                "source_provenance": "COMMITTED_PCM_VAD_S01",
                "end_provisional": False,
                "speaker_id": None,
                "speaker_attribution": "UNVERIFIED_TRACK_OWNER_ONLY",
                "start_ms": 0,
                "end_ms": 1000,
                "uncertainty_ms": 2.0,
                "clock_status": "VALIDATED_RELATIVE",
                "intersects_window": True,
                "crosses_window_boundary": False,
            },
            {
                "meeting_id": "22222222-2222-4222-8222-222222222222",
                "namespace": "streaming_s01",
                "track_id": "track-host",
                "participant_id": "host@example.com",
                "recording_epoch": 0,
                "turn_id": "turn-1",
                "segment_id": "track-host:1600",
                "revision": 2,
                "status": "PARTIAL",
                "text": "doan nhap da bi thu hoi",
                "disposition": "RETRACTED",
                "superseded_by": "track-host:0",
                "source_sample_start": 4800,
                "source_sample_end": 24000,
                "source_sample_rate": 48000,
                "source_provenance": "COMMITTED_PCM_VAD_S01",
                "end_provisional": True,
                "speaker_id": None,
                "speaker_attribution": "UNVERIFIED_TRACK_OWNER_ONLY",
                "start_ms": 100,
                "end_ms": 500,
                "uncertainty_ms": 2.0,
                "clock_status": "VALIDATED_RELATIVE",
                "intersects_window": None,
            },
            {
                "meeting_id": "22222222-2222-4222-8222-222222222222",
                "namespace": "streaming_s01",
                "track_id": "track-mod",
                "participant_id": "mod@example.com",
                "recording_epoch": 0,
                "turn_id": "turn-2",
                "segment_id": "track-mod:4800",
                "revision": 2,
                "status": "PARTIAL",
                "text": "Quan kiem tra pipeline CI chieu nay.",
                "disposition": "CURRENT",
                "superseded_by": None,
                "source_sample_start": 14400,
                "source_sample_end": 62400,
                "source_sample_rate": 48000,
                "source_provenance": "COMMITTED_PCM_VAD_S01",
                "end_provisional": True,
                "speaker_id": None,
                "speaker_attribution": "UNVERIFIED_TRACK_OWNER_ONLY",
                "start_ms": 300,
                "end_ms": 1300,
                "uncertainty_ms": 3.5,
                "clock_status": "VALIDATED_RELATIVE",
                "intersects_window": True,
                "crosses_window_boundary": False,
            },
        ],
        "unmapped_segments": [
            {
                "meeting_id": "22222222-2222-4222-8222-222222222222",
                "track_id": "track-uncalibrated",
                "participant_id": "guest@example.com",
                "segment_id": "track-uncalibrated:0",
                "revision": 2,
                "status": "FINAL",
                "text": "Long chuan bi slide bao cao.",
                "disposition": "CURRENT",
                "speaker_id": None,
                "speaker_attribution": "UNVERIFIED_TRACK_OWNER_ONLY",
                "start_ms": None,
                "end_ms": None,
                "clock_status": "UNSYNCHRONIZED",
                "window_membership": "UNKNOWN",
            }
        ],
        "has_more": False,
        "next_cursor": "eyJpZCI6IjIyIn0.sig",
    }

    parsed_from_json = parse_transcript_input(
        snapshot_payload["meeting_id"],
        raw_text=json.dumps(snapshot_payload, ensure_ascii=False),
    )
    assert len(parsed_from_json) == 2
    assert [s.segment_id for s in parsed_from_json] == ["track-host:0", "track-mod:4800"]
    assert parsed_from_json[0].is_final is True
    assert parsed_from_json[0].revision == 3
    # Track owner (participant_id) must NEVER be promoted to voice-verified speaker_id.
    assert parsed_from_json[0].speaker_id is None
    assert parsed_from_json[1].is_final is False
    assert parsed_from_json[1].speaker_id is None

    # Unmapped segments (clock_status != VALIDATED_RELATIVE or start_ms=None) must NEVER
    # have fabricated timestamps invented for them.
    unmapped = parse_transcript_input(
        snapshot_payload["meeting_id"],
        segments_data=snapshot_payload["unmapped_segments"],
    )
    assert unmapped == []

    envelope = {
        "result": "proposals",
        "summary": "Tri finalizes ASR report, Quan checks CI pipeline, and Long prepares slides.",
        "proposals": [
            {
                "proposal_id": "prop-s01-1",
                "operation": "create_task",
                "title": "Chot bao cao ASR",
                "owner": "Tri",
                "deadline": "2026-11-27T17:00:00+07:00",
                "source_refs": [{"segment_id": "track-host:0", "revision": 1}],
                "missing_fields": [],
                "status": "ready",
            },
            {
                "proposal_id": "prop-s01-2",
                "operation": "create_task",
                "title": "Kiem tra pipeline CI",
                "owner": "Quan",
                "source_refs": [{"segment_id": "track-mod:4800", "revision": 2}],
                "missing_fields": [],
                "status": "ready",
            },
            {
                "proposal_id": "prop-s01-3",
                "operation": "create_task",
                "title": "Chuan bi slide bao cao",
                "owner": "Long",
                "source_refs": [{"segment_id": "track-uncalibrated:0", "revision": 1}],
                "missing_fields": [],
                "status": "ready",
            },
        ],
        "questions": [],
    }
    analyzer, requests = make_analyzer(
        monkeypatch,
        [httpx.Response(200, json=structured_http_response(envelope))],
        profile="fast",
    )
    try:
        res = analyze_transcript_payload(snapshot_payload, agent_factory=lambda _: analyzer)
        assert res.meeting_id == "22222222-2222-4222-8222-222222222222"
        assert res.assistant_status == "completed"
        assert len(res.transcripts) == 2
        assert all(seg.speaker_id is None for seg in res.transcripts)

        prompt_text = requests[0]["contents"][0]["parts"][0]["text"]
        assert "IMPORTANT: transcript_coverage.is_complete is false" in prompt_text
        prompt_json = json.loads(prompt_text.splitlines()[-1])

        # Verify dialogue provenance preserves track owner separately from unverified speaker_id.
        turn0 = prompt_json["transcripts"][0]
        assert turn0["segment_id"] == "track-host:0"
        assert turn0["speaker_id"] is None
        assert turn0["track_id"] == "track-host"
        assert turn0["track_owner_participant_id"] == "host@example.com"
        assert turn0["speaker_attribution"] == "UNVERIFIED_TRACK_OWNER_ONLY"
        assert turn0["is_final"] is True
        assert turn0["status"] == "FINAL"

        # Verify ML receives full coverage, audio gap, provisional and unmapped-clock awareness.
        cov = prompt_json["transcript_coverage"]
        assert cov["snapshot_status"] == "PARTIAL"
        assert cov["is_complete"] is False
        assert cov["has_audio_gaps"] is True
        assert cov["audio_gaps"][0]["status"] == "MISSING_AUDIO"
        assert cov["audio_gaps"][0]["start_ms"] == 1000
        assert len(cov["uncovered_tracks"]) == 1
        assert "track-uncalibrated" in cov["unvalidated_clock_tracks"]
        assert cov["provisional_segment_ids"] == ["track-mod:4800"]
        assert cov["unmapped_segment_count"] == 1
        assert cov["unmapped_segments"][0]["segment_id"] == "track-uncalibrated:0"
        assert cov["unmapped_segments"][0]["start_ms"] is None
        assert cov["unmapped_segments"][0]["end_ms"] is None
        assert cov["unmapped_segments"][0]["speaker_id"] is None
        assert cov["unmapped_segments"][0]["track_owner_participant_id"] == "guest@example.com"
        assert cov["unmapped_segments"][0]["speaker_attribution"] == "UNVERIFIED_TRACK_OWNER_ONLY"

        assert res.proposal_batch is not None
        p1, p2, p3 = res.proposal_batch.proposals
        # Authoritative S01 revision (3) from snapshot overrides LLM's guessed revision (1).
        assert p1.source_refs[0].segment_id == "track-host:0"
        assert p1.source_refs[0].revision == 3
        assert p1.status == "needs_clarification"
        assert "source_revision" in p1.missing_fields
        # Proposal citing only a PARTIAL (is_final=False) segment is downgraded to needs_clarification.
        assert p2.source_refs[0].segment_id == "track-mod:4800"
        assert p2.source_refs[0].revision == 2
        assert p2.status == "needs_clarification"
        assert "final_transcript" in p2.missing_fields
        # Proposal citing an unmapped/unvalidated-clock segment keeps its SourceRef with authoritative
        # revision (2) and is downgraded to needs_clarification with "validated_clock".
        assert p3.source_refs[0].segment_id == "track-uncalibrated:0"
        assert p3.source_refs[0].revision == 2
        assert p3.status == "needs_clarification"
        assert "validated_clock" in p3.missing_fields
    finally:
        analyzer.close()


def test_unvalidated_clock_only_snapshot_never_fabricates_timestamps_or_reports_no_speech(
    monkeypatch,
):
    snapshot_payload = {
        "request_id": "req-uncalibrated-only",
        "window": {"start_ms": 0, "end_ms": 15000},
        "meeting_id": "33333333-3333-4333-8333-333333333333",
        "namespace": "streaming_s01",
        "policy": "FINAL_ONLY",
        "status": "PARTIAL",
        "coverage": [
            {
                "turn_id": "turn-u1",
                "track_id": "track-u1",
                "status": "RUNNING",
                "clock_status": "UNSYNCHRONIZED",
                "start_ms": 0,
                "end_ms": 15000,
                "gaps": [],
                "covered": False,
            }
        ],
        "segments": [],
        "unmapped_segments": [
            {
                "meeting_id": "33333333-3333-4333-8333-333333333333",
                "track_id": "track-u1",
                "participant_id": "member@example.com",
                "segment_id": "track-u1:0",
                "revision": 1,
                "status": "FINAL",
                "text": "Minh chuan bi moi truong pilot.",
                "disposition": "CURRENT",
                "speaker_id": None,
                "start_ms": None,
                "end_ms": None,
                "clock_status": "UNSYNCHRONIZED",
            }
        ],
        "has_more": False,
    }
    envelope = {
        "result": "proposals",
        "summary": "Minh prepares pilot environment (clock unvalidated).",
        "proposals": [
            {
                "proposal_id": "prop-u1",
                "operation": "create_task",
                "title": "Prepare pilot environment",
                "owner": "Minh",
                "source_refs": [{"segment_id": "track-u1:0", "revision": 1}],
                "missing_fields": [],
                "status": "ready",
            }
        ],
        "questions": [],
    }
    analyzer, requests = make_analyzer(
        monkeypatch,
        [httpx.Response(200, json=structured_http_response(envelope))],
        profile="fast",
    )
    try:
        res = analyze_transcript_payload(snapshot_payload, agent_factory=lambda _: analyzer)
        assert res.transcripts == []
        assert res.assistant_status == "completed"
        assert res.proposal_batch is not None
        assert res.proposal_batch.result == "needs_clarification"
        draft = res.proposal_batch.proposals[0]
        assert draft.status == "needs_clarification"
        assert "validated_clock" in draft.missing_fields
        prompt_json = json.loads(requests[0]["contents"][0]["parts"][0]["text"].splitlines()[-1])
        assert prompt_json["transcripts"] == []
        assert prompt_json["transcript_coverage"]["unmapped_segments"][0]["start_ms"] is None
    finally:
        analyzer.close()

def test_mixed_snapshot_references_require_all_evidence_to_be_current_and_final():
    from meeting_api.transcript_job import parse_transcript_input
    from meeting_intelligence.tools.definitions.proposals import LlmProposalEnvelope
    from meeting_intelligence.tools.handlers.validator import normalize_proposal_batch

    rows = [
        dict(segment_id=key, revision=2, start_ms=0, end_ms=500, text=key, status=status,
             disposition=disposition, clock_status="VALIDATED_RELATIVE")
        for key, status, disposition in [
            ("a", "FINAL", "CURRENT"), ("b", "PARTIAL", "CURRENT"), ("c", "PARTIAL", "RETRACTED"),
        ]
    ]
    segments = parse_transcript_input("m", segments_data=rows)
    for key, rev, quote, missing in [
        ("a", 2, "a", None),
        ("a", 1, None, "source_revision"),
        ("a", 2, "hallucinated quotation", "source_quote"),
        ("b", 2, None, "final_transcript"),
        ("c", 2, None, "source_refs"),
    ]:
        envelope = LlmProposalEnvelope.model_validate({
            "result": "proposals", "summary": "Test", "proposals": [{
                "proposal_id": "p", "title": "Review", "operation": "create_task",
                "source_refs": [
                    {"segment_id": "a", "revision": 2},
                    {"segment_id": key, "revision": rev, "quote": quote},
                ],
            }],
        })
        proposal = normalize_proposal_batch(envelope, meeting_id="m", transcripts=segments).proposals[0]
        if missing:
            assert proposal.status == "needs_clarification" and missing in proposal.missing_fields
            assert not any(ref.quote == "hallucinated quotation" for ref in proposal.source_refs)
        else:
            assert proposal.status == "ready"
