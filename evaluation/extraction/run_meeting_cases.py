"""Replay declared meeting cases through the production transcript worker and score results."""

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter

from meeting_api.transcript_job import analyze_transcript_payload
from meeting_intelligence.adapters.llm.providers.proposals import GeminiProposalAnalyzer
from meeting_intelligence.settings import AgentSettings
from meeting_intelligence.tools.definitions.live_advice import LIVE_PROMPT_VERSION

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CASES = ROOT / "evaluation" / "extraction" / "meeting_cases.json"
DEFAULT_REPORT = ROOT / "evaluation" / "reports" / "llm_meeting_cases.json"


def worker_payload(case):
    segments = []
    for turn in case["turns"]:
        repetitions = turn.get("repeat", 1)
        for index in range(repetitions):
            start_ms = turn["at_ms"] + index * turn.get("step_ms", 0)
            segments.append({
                "segment_id": turn["id"] if repetitions == 1 else f"{turn['id']}-{index + 1}",
                "start_ms": start_ms,
                "end_ms": start_ms + 3000,
                "speaker_id": turn["speaker"],
                "text": (turn["text"] * turn.get("repeat_text", 1)).strip(),
            })
    return {
        "meetingId": case["id"],
        "profile": case["profile"],
        "meetingStartedAt": case["meeting_started_at"],
        "segments": sorted(segments, key=lambda segment: segment["start_ms"]),
        "workspaceContext": case.get("workspace_context", {}),
        "analysisMode": "live",
    }


def proposal_matches(proposal, expected):
    evidence = {ref["segment_id"] for ref in proposal["source_refs"]}
    if not set(expected.get("evidence", [])) <= evidence:
        return False
    for key, value in expected.items():
        if key == "evidence":
            continue
        observed = proposal.get(key)
        if key in {"deadline", "start", "end"} and observed and value:
            if datetime.fromisoformat(observed) != datetime.fromisoformat(value):
                return False
        elif observed != value:
            return False
    return True


def score(case, payload, result):
    expected = case["expected"]
    status = result["assistant_status"]
    proposals = (result.get("proposal_batch") or {}).get("proposals", [])
    advice = result.get("technical_suggestions") or []
    expected_status = expected.get("assistant_status", "completed")
    reasons = []
    if status != expected_status:
        reasons.append(f"Expected assistant status {expected_status}; observed {status}.")
    if expected.get("error_contains", "").casefold() not in (
        result.get("assistant_error") or ""
    ).casefold():
        reasons.append("The expected error was not reported.")
    if len(proposals) != len(expected["proposals"]):
        reasons.append(f"Expected {len(expected['proposals'])} proposals; observed {len(proposals)}.")
    unmatched = list(proposals)
    for spec in expected["proposals"]:
        match = next((item for item in unmatched if proposal_matches(item, spec)), None)
        if match is None:
            reasons.append(f"Missing proposal matching {json.dumps(spec, ensure_ascii=False)}.")
        else:
            unmatched.remove(match)
    source = {segment["segment_id"]: segment["text"] for segment in payload["segments"]}
    preserved = {segment["segment_id"]: segment["text"] for segment in result["transcripts"]}
    if preserved != source:
        reasons.append("The worker did not preserve all source segments.")
    for proposal in proposals:
        for ref in proposal["source_refs"]:
            text = source.get(ref["segment_id"])
            if text is None or (ref.get("quote") and ref["quote"] not in text):
                reasons.append(f"Invalid transcript quotation at {ref['segment_id']}.")
    if sorted(item["runbook_id"] for item in advice) != sorted(expected["runbook_ids"]):
        reasons.append("The cited deployment runbooks differ from the expected runbooks.")
    if "advice_segments" in expected and (
        sorted(item["segment_id"] for item in advice) != sorted(expected["advice_segments"])
    ):
        reasons.append("The deployment advice cites the wrong transcript segment.")
    if any(
        term.casefold() not in " ".join(item["next_step"] for item in advice).casefold()
        for term in expected.get("advice_contains", [])
    ):
        reasons.append("The expected diagnostic step was missing.")
    return reasons


def evaluate(manifest, analyze=analyze_transcript_payload):
    settings = AgentSettings()
    rows = []
    for case in manifest["cases"]:
        row = {key: case[key] for key in ("id", "phase", "source", "reviewer")}
        row["source_kind"] = case.get("source_kind", "synthetic")
        rows.append(row)
        if "pending" in case:
            row.update(status="pending_review", reasons=[case["pending"]])
            continue
        if row["source_kind"] in {"real", "participant"} and (
            not case["reviewer"] or case.get("gemini_use_approved") is not True
        ):
            row.update(status="pending_review", reasons=["Live participant replay requires review and Gemini approval."])
            continue
        payload = worker_payload(case)
        usage = Counter()

        class MeasuredAnalyzer(GeminiProposalAnalyzer):
            def _call_model(self, *args, **kwargs):
                response = super()._call_model(*args, **kwargs)
                metadata = getattr(response, "usage_metadata", None)
                if metadata is not None:
                    for field in ("prompt_token_count", "candidates_token_count",
                                  "thoughts_token_count", "cached_content_token_count"):
                        count = getattr(metadata, field, None)
                        if count is not None:
                            usage[field] += count
                return response

        start = perf_counter()
        evaluated = (
            analyze(payload, agent_factory=lambda profile: MeasuredAnalyzer(settings, profile))
            if analyze is analyze_transcript_payload
            else analyze(payload)
        )
        result = evaluated.model_dump(mode="json")
        reasons = score(case, payload, result)
        row.update(
            status="failed" if reasons else "passed",
            reasons=reasons,
            profile=payload["profile"],
            configured_model=settings.profile(payload["profile"]).model,
            prompt_version=LIVE_PROMPT_VERSION,
            meeting_started_at=payload["meetingStartedAt"],
            elapsed_ms=round((perf_counter() - start) * 1000),
            token_usage=dict(usage) or None,
            grounded_references=grounded_references(payload, result),
            extraction_counts=extraction_counts(case, result) if result["assistant_status"] == "completed" else None,
            transcript_segments=len(payload["segments"]),
            duration_ms=payload["segments"][-1]["end_ms"] - payload["segments"][0]["start_ms"],
            critical_failures=critical_failures(case, payload, result),
            expected=case["expected"],
            observed={key: result.get(key) for key in (
                "assistant_status", "assistant_error", "proposal_batch", "technical_suggestions"
            )},
        )
    return rows


def grounded_references(payload, result):
    segments = {segment["segment_id"]: segment["text"] for segment in payload["segments"]}
    refs = [ref for proposal in (result.get("proposal_batch") or {}).get("proposals", [])
            for ref in proposal["source_refs"]]
    supported = sum(
        ref["segment_id"] in segments and
        (not ref.get("quote") or ref["quote"] in segments[ref["segment_id"]])
        for ref in refs
    )
    return {"supported": supported, "total": len(refs)}


def extraction_counts(case, result):
    expected = case["expected"]["proposals"]
    actual = (result.get("proposal_batch") or {}).get("proposals", [])
    remaining = list(actual)
    matched = 0
    for spec in expected:
        match = next((proposal for proposal in remaining if proposal_matches(proposal, spec)), None)
        if match:
            remaining.remove(match)
            matched += 1
    precision = matched / len(actual) if actual else None
    recall = matched / len(expected) if expected else None
    return {
        "true_positive": matched, "false_positive": len(actual) - matched, "false_negative": len(expected) - matched,
        "precision": precision, "recall": recall,
        "f1": (2 * matched / (len(actual) + len(expected))) if actual or expected else None,
    }


def critical_failures(case, payload, result):
    expected = case["expected"]["proposals"]
    source = {segment["segment_id"]: segment["text"] for segment in payload["segments"]}
    failures = []
    for proposal in (result.get("proposal_batch") or {}).get("proposals", []):
        for ref in proposal["source_refs"]:
            text = source.get(ref["segment_id"])
            if text is None or (ref.get("quote") and ref["quote"] not in text):
                failures.append("Proposal cites unsupported transcript evidence.")
        details = {key: proposal[key] for key in ("owner", "deadline") if proposal.get(key) is not None}
        if details and not any(spec.get("operation") == proposal["operation"]
                               and proposal_matches(proposal, {key: spec.get(key) for key in details})
                               for spec in expected):
            failures.append("Proposal cites an unsupported owner or deadline.")
    for advice in result.get("technical_suggestions") or []:
        if advice["segment_id"] not in source:
            failures.append("Technical advice cites unsupported transcript evidence.")
    return failures


def acceptance(rows):
    phase2 = [row for row in rows if row["phase"] == 2 and row["status"] in {"passed", "failed"}]
    reviewed = [row for row in phase2 if row["reviewer"]]
    counts = {
        "reviewed": len(reviewed), "long": sum(row["duration_ms"] >= 600000 for row in reviewed),
        "participant": sum(row["source_kind"] in {"real", "participant"} for row in reviewed),
        "passed": sum(row["status"] == "passed" for row in reviewed),
        "critical": sum(len(row["critical_failures"]) for row in reviewed),
    }
    checks = {
        "reviewed": counts["reviewed"] >= 8, "long": counts["long"] >= 4,
        "participant": counts["participant"] >= 2,
        "pass_rate": counts["reviewed"] > 0 and counts["passed"] / counts["reviewed"] >= 7 / 8,
        "no_critical": counts["critical"] == 0,
    }
    return {"passed": all(checks.values()), "counts": counts, "checks": checks}


def probe_profiles(settings):
    rows = []
    for name in ("fast", "deep"):
        profile = settings.profile(name)
        start = perf_counter()
        result = analyze_transcript_payload({
            "profile": name, "analysisMode": "live",
            "rawText": "Linh: Chúng ta đang kiểm tra kết nối. Chưa giao việc mới.",
        })
        rows.append({"profile": name, "model": profile.model, "status": result.assistant_status,
                     "error": result.assistant_error, "elapsed_ms": round((perf_counter() - start) * 1000)})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--output", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--run-gemini", action="store_true", help="Enable real Gemini requests.")
    parser.add_argument("--probe-profiles", action="store_true", help="Check each configured Gemini profile first.")
    parser.add_argument("--acceptance", action="store_true", help="Require the reviewed Phase 2 evidence gate.")
    args = parser.parse_args()
    raw = args.cases.read_bytes()
    manifest = json.loads(raw)
    if not args.run_gemini:
        for case in manifest["cases"]:
            print(f"{case['id']}: {'pending review' if 'pending' in case else 'ready to replay'}")
        return 0
    probes = probe_profiles(AgentSettings()) if args.probe_profiles else []
    for probe in probes:
        print(f"{probe['profile']} ({probe['model']}): {probe['status']} {probe['error'] or ''}", flush=True)
    profiles_ok = all(probe["status"] == "completed" for probe in probes)
    rows = evaluate(manifest) if profiles_ok else []
    report = {
        "case_version": manifest["version"],
        "case_sha256": hashlib.sha256(raw).hexdigest(),
        "run_at": datetime.now(timezone.utc).isoformat(),
        "provider": "gemini",
        "probes": probes,
        "cases": rows,
        "acceptance": acceptance(rows),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for row in rows:
        print(f"{row['id']}: {row['status']}")
    print(f"Report: {args.output}")
    return int(not profiles_ok or (args.acceptance and not report["acceptance"]["passed"])
               or (not args.acceptance and any(row["status"] == "failed" for row in rows)))


if __name__ == "__main__":
    raise SystemExit(main())
