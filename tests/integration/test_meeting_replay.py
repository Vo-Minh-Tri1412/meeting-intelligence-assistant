"""Verify the meeting replay detects mismatches without requesting Gemini."""

import json

from evaluation.extraction.run_meeting_cases import DEFAULT_CASES, score, worker_payload


def test_replay_scores_a_long_meeting_and_rejects_an_outdated_or_ungrounded_proposal():
    manifest = json.loads(DEFAULT_CASES.read_text(encoding="utf-8"))
    case = next(item for item in manifest["cases"] if item["id"] == "p1-long-deadline-correction")
    payload = worker_payload(case)
    assert len(payload["segments"]) == 110
    assert payload["segments"][-1]["start_ms"] > 20 * 60 * 1000
    proposal = {
        "operation": "create_task",
        "owner": "Linh",
        "deadline": "2026-11-23T03:00:00Z",
        "status": "ready",
        "source_refs": [{"segment_id": "initial"}, {"segment_id": "revision"}],
    }
    result = {
        "assistant_status": "completed",
        "transcripts": payload["segments"],
        "proposal_batch": {"proposals": [proposal]},
    }
    assert score(case, payload, result) == []
    proposal["deadline"] = "2026-11-22T17:00:00+07:00"
    proposal["source_refs"][1]["quote"] = "Fabricated quote."
    result["proposal_batch"]["proposals"].append(proposal.copy())
    reasons = score(case, payload, result)
    assert any("observed 2" in reason for reason in reasons)
    assert any("Missing proposal" in reason for reason in reasons)
    assert any("Invalid transcript quotation" in reason for reason in reasons)
