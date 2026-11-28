"""Standalone clean-transcript analysis job for independent LLM testing (0 ASR wait)."""

import argparse
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

from meeting_api.orchestration.audio_analysis import AudioAnalysisResult, proposal_agent
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.ports.chat import AgentError, PromptBudgetError
from meeting_intelligence.tools.definitions.live_advice import TechnicalSuggestion

TIMESTAMP_LINE_RE = re.compile(
    r"^\s*(?:\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]\s*)?(?:([A-Za-zÀ-ỹ0-9_ .@-]{1,40})\s*:\s+)?(.+?)\s*$"
)


class LiveTranscriptAnalysisResult(AudioAnalysisResult):
    assistant_error_code: str | None = None
    llm_provider: str | None = None
    llm_response_id: str | None = None
    llm_input_tokens: int | None = None
    gemini_response_id: str | None = None
    technical_suggestions: list[TechnicalSuggestion]
    draft_updates: list[dict] | None = None
    draft_context_stats: dict[str, int] | None = None


def parse_started_at(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    text = str(raw).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    if parsed.utcoffset() is None:
        raise ValueError("meetingStartedAt must include a timezone offset (e.g. +07:00).")
    return parsed


def _has_unvalidated_clock_or_missing_timestamp(item: dict) -> bool:
    if "track_id" in item and item.get("clock_status") != "VALIDATED_RELATIVE":
        return True
    if "clock_status" in item and item.get("start_ms") is None:
        return True
    clock_status = item.get("clock_status")
    if clock_status is not None and str(clock_status) != "VALIDATED_RELATIVE":
        return True
    if "start_ms" in item and item.get("start_ms") is None:
        return True
    return False


def _resolve_snapshot_source(payload: dict) -> dict:
    raw_text = payload.get("rawText")
    if (
        payload.get("segments") is None
        and isinstance(raw_text, str)
        and raw_text.strip().startswith("{")
    ):
        try:
            decoded = json.loads(raw_text.strip())
            if isinstance(decoded, dict) and any(
                k in decoded for k in ("segments", "unmapped_segments", "coverage", "namespace")
            ):
                merged = dict(decoded)
                for key, val in payload.items():
                    if val is not None or key not in merged:
                        merged[key] = val
                return merged
        except json.JSONDecodeError:
            pass
    return payload


def parse_transcript_input(
    meeting_id: str,
    *,
    raw_text: str | None = None,
    segments_data: list[dict] | None = None,
) -> list[TranscriptSegment]:
    if segments_data is not None:
        built: list[TranscriptSegment] = []
        for idx, item in enumerate(segments_data):
            if str(item.get("disposition") or "CURRENT").upper() == "RETRACTED":
                continue
            # Never invent timestamps for unmapped or unvalidated-clock segments.
            if _has_unvalidated_clock_or_missing_timestamp(item):
                continue
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            if "start_ms" in item:
                start_ms = max(0, int(round(float(item["start_ms"]))))
            else:
                start_ms = idx * 5000
            if "end_ms" in item:
                end_raw = item.get("end_ms")
                end_ms = max(start_ms, int(round(float(end_raw)))) if end_raw is not None else None
            else:
                end_ms = None if "track_id" in item or "clock_status" in item else start_ms + 4000
            # Do not treat participant_id / track owner as a voice-verified speaker_id.
            raw_speaker = item.get("speaker_id")
            speaker = (
                str(raw_speaker).strip()
                if raw_speaker is not None and str(raw_speaker).strip()
                else None
            )
            seg_id = str(item.get("segment_id") or f"segment-{idx:06d}").strip()
            rev_raw = item.get("revision")
            revision = max(1, int(rev_raw)) if rev_raw is not None else 1
            if "is_final" in item and item.get("is_final") is not None:
                is_final = bool(item.get("is_final"))
            elif item.get("status") is not None:
                is_final = str(item.get("status")).upper() == "FINAL"
            else:
                is_final = True
            built.append(
                TranscriptSegment(
                    meeting_id=meeting_id,
                    segment_id=seg_id,
                    sequence=len(built),
                    revision=revision,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    speaker_id=speaker,
                    text=text,
                    is_final=is_final,
                )
            )
        return built

    content = (raw_text or "").strip()
    if not content:
        return []

    # Support pasting a JSON array of segment objects or a snapshot response object directly.
    if content.startswith("[") or content.startswith("{"):
        try:
            decoded = json.loads(content)
            if isinstance(decoded, list) and all(isinstance(row, dict) for row in decoded):
                return parse_transcript_input(meeting_id, segments_data=decoded)
            if isinstance(decoded, dict) and isinstance(decoded.get("segments"), list):
                return parse_transcript_input(meeting_id, segments_data=decoded["segments"])
        except json.JSONDecodeError:
            pass

    segments: list[TranscriptSegment] = []
    cursor_ms = 0
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        match = TIMESTAMP_LINE_RE.match(stripped)
        if not match:
            continue
        hours, minutes, seconds, speaker, utterance = match.groups()
        if minutes is not None and seconds is not None:
            total_sec = (int(hours or 0) * 3600) + (int(minutes) * 60) + int(seconds)
            start_ms = max(cursor_ms, total_sec * 1000)
        else:
            start_ms = cursor_ms
        end_ms = start_ms + 4000
        cursor_ms = end_ms
        idx = len(segments)
        segments.append(
            TranscriptSegment(
                meeting_id=meeting_id,
                segment_id=f"segment-{idx:06d}",
                sequence=idx,
                revision=1,
                start_ms=start_ms,
                end_ms=end_ms,
                speaker_id=speaker.strip() if speaker and speaker.strip() else None,
                text=utterance.strip(),
                is_final=True,
            )
        )
    return segments


def extract_transcript_coverage(
    source: dict, transcripts: list[TranscriptSegment]
) -> dict | None:
    raw_segments = [s for s in (source.get("segments") or []) if isinstance(s, dict)]
    explicit_unmapped = [s for s in (source.get("unmapped_segments") or []) if isinstance(s, dict)]
    coverage_rows = [c for c in (source.get("coverage") or []) if isinstance(c, dict)]

    has_snapshot_envelope = any(
        key in source
        for key in ("coverage", "unmapped_segments", "namespace", "policy", "window", "status")
    )
    has_multitrack_segment_fields = any(
        any(
            k in item
            for k in (
                "clock_status",
                "track_id",
                "participant_id",
                "speaker_attribution",
                "status",
            )
        )
        or ("start_ms" in item and item.get("start_ms") is None)
        or item.get("is_final") is False
        for item in raw_segments
    )
    if not has_snapshot_envelope and not has_multitrack_segment_fields:
        return None

    skipped_unvalidated = [
        item
        for item in raw_segments
        if str(item.get("disposition") or "CURRENT").upper() != "RETRACTED"
        and _has_unvalidated_clock_or_missing_timestamp(item)
        and str(item.get("text") or "").strip()
    ]
    seen_unmapped: set[tuple[str, int]] = set()
    unmapped_segments: list[dict] = []
    for item in [*explicit_unmapped, *skipped_unvalidated]:
        if str(item.get("disposition") or "CURRENT").upper() == "RETRACTED":
            continue
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        seg_id = str(item.get("segment_id") or "").strip()
        revision = max(1, int(item.get("revision") or 1))
        key = (seg_id, revision)
        if seg_id and key in seen_unmapped:
            continue
        if seg_id:
            seen_unmapped.add(key)
        unmapped_segments.append(
            {
                "segment_id": seg_id or None,
                "revision": revision,
                "track_id": item.get("track_id"),
                "track_owner_participant_id": item.get("participant_id"),
                "recording_epoch": item.get("recording_epoch"),
                "turn_id": item.get("turn_id"),
                "speaker_id": item.get("speaker_id") or None,
                "speaker_attribution": (
                    item.get("speaker_attribution") or "UNVERIFIED_TRACK_OWNER_ONLY"
                ),
                "clock_status": item.get("clock_status") or "UNSYNCHRONIZED",
                "status": item.get("status") or ("FINAL" if item.get("is_final", True) else "PARTIAL"),
                "source_sample_start": item.get("source_sample_start"),
                **({"estimated_utterance_at": item["estimated_utterance_at"]}
                   if isinstance(item.get("estimated_utterance_at"), str) else {}),
                "source_sample_end": item.get("source_sample_end"),
                "start_ms": None,
                "end_ms": None,
                "text": text,
            }
        )

    audio_gaps: list[dict] = []
    uncovered_tracks: list[dict] = []
    unvalidated_clock_tracks: list[str] = []
    for row in coverage_rows:
        track_ref = str(row.get("track_id") or row.get("turn_id") or "unknown")
        clock_status = row.get("clock_status")
        if clock_status is not None and str(clock_status) != "VALIDATED_RELATIVE":
            if track_ref not in unvalidated_clock_tracks:
                unvalidated_clock_tracks.append(track_ref)
        row_gaps = [g for g in (row.get("gaps") or []) if isinstance(g, dict)]
        for gap in row_gaps:
            audio_gaps.append(
                {
                    "track_id": row.get("track_id"),
                    "turn_id": row.get("turn_id"),
                    "status": gap.get("status") or "MISSING_AUDIO",
                    "source_sample_start": gap.get("source_sample_start", gap.get("start")),
                    "source_sample_end": gap.get("source_sample_end", gap.get("end")),
                    "start_ms": gap.get("start_ms"),
                    "end_ms": gap.get("end_ms"),
                }
            )
        row_status = str(row.get("status") or "")
        if not row_gaps and (
            row_status in {"MISSING_AUDIO", "PENDING_CAPTURE"}
            or row_status.startswith("BLOCKED")
        ):
            audio_gaps.append(
                {
                    "track_id": row.get("track_id"),
                    "turn_id": row.get("turn_id"),
                    "status": row_status,
                    "source_sample_start": None,
                    "source_sample_end": None,
                    "start_ms": row.get("start_ms"),
                    "end_ms": row.get("end_ms"),
                }
            )
        if not bool(row.get("covered", True)):
            uncovered_tracks.append(
                {
                    "turn_id": row.get("turn_id"),
                    "track_id": row.get("track_id"),
                    "status": row.get("status"),
                    "clock_status": clock_status,
                    "covered": False,
                    "start_ms": row.get("start_ms"),
                    "end_ms": row.get("end_ms"),
                    "processing_watermark": row.get("processing_watermark"),
                }
            )

    for u in unmapped_segments:
        track_ref = str(u.get("track_id") or u.get("turn_id") or u.get("segment_id") or "unmapped")
        if track_ref not in unvalidated_clock_tracks:
            unvalidated_clock_tracks.append(track_ref)

    provisional_segment_ids = [seg.segment_id for seg in transcripts if not seg.is_final]
    has_more = bool(source.get("has_more", False))
    raw_status = str(source.get("status") or "").upper()
    has_incomplete_signals = bool(
        audio_gaps
        or uncovered_tracks
        or unvalidated_clock_tracks
        or unmapped_segments
        or provisional_segment_ids
        or has_more
    )
    snapshot_status = (
        "PARTIAL"
        if (raw_status == "PARTIAL" or has_incomplete_signals)
        else (raw_status or "COMPLETE")
    )
    is_complete = snapshot_status == "COMPLETE" and not has_incomplete_signals

    return {
        "snapshot_status": snapshot_status,
        "is_complete": is_complete,
        "policy": source.get("policy"),
        "window": source.get("window"),
        "has_more": has_more,
        "has_audio_gaps": bool(audio_gaps),
        "audio_gaps": audio_gaps,
        "uncovered_tracks": uncovered_tracks,
        "unvalidated_clock_tracks": unvalidated_clock_tracks,
        "provisional_segment_ids": provisional_segment_ids,
        "unmapped_segment_count": len(unmapped_segments),
        "unmapped_segments": unmapped_segments,
    }


def analyze_transcript_payload(payload: dict, *, agent_factory=proposal_agent) -> AudioAnalysisResult:
    source = _resolve_snapshot_source(payload)
    meeting_id = (
        str(source.get("meetingId") or source.get("meeting_id") or "transcript-analysis").strip()
        or "transcript-analysis"
    )
    profile = source.get("profile") if source.get("profile") in {"fast", "deep"} else "deep"
    meeting_started_at = parse_started_at(source.get("meetingStartedAt"))
    transcripts = parse_transcript_input(
        meeting_id,
        raw_text=source.get("rawText"),
        segments_data=source.get("segments"),
    )
    transcript_coverage = extract_transcript_coverage(source, transcripts)

    if not transcripts and (
        transcript_coverage is None
        or (
            transcript_coverage.get("is_complete", True)
            and not transcript_coverage.get("unmapped_segments")
        )
    ):
        return AudioAnalysisResult(
            meeting_id=meeting_id,
            transcripts=[],
            assistant_status="no_speech",
            profile=profile,
        )

    raw_by_id: dict[str, dict] = {}
    for raw_item in source.get("segments") or []:
        if isinstance(raw_item, dict) and raw_item.get("segment_id"):
            raw_by_id[str(raw_item["segment_id"]).strip()] = raw_item

    dialogue = []
    for segment in transcripts:
        item = segment.model_dump(
            include={"segment_id", "revision", "start_ms", "end_ms", "speaker_id", "text"}
        )
        raw_seg = raw_by_id.get(segment.segment_id)
        if raw_seg is not None:
            if (
                "is_final" in raw_seg
                or "status" in raw_seg
                or not segment.is_final
            ):
                item["is_final"] = segment.is_final
            if raw_seg.get("status") is not None:
                item["status"] = raw_seg.get("status")
            if raw_seg.get("end_provisional") is not None:
                item["end_provisional"] = bool(raw_seg.get("end_provisional"))
            if (
                raw_seg.get("track_id") is not None
                or raw_seg.get("participant_id") is not None
                or raw_seg.get("speaker_attribution") is not None
            ):
                item["track_id"] = raw_seg.get("track_id")
                item["track_owner_participant_id"] = raw_seg.get("participant_id")
                if raw_seg.get("recording_epoch") is not None:
                    item["recording_epoch"] = raw_seg.get("recording_epoch")
                if raw_seg.get("turn_id") is not None:
                    item["turn_id"] = raw_seg.get("turn_id")
                item["speaker_attribution"] = raw_seg.get("speaker_attribution") or (
                    "UNVERIFIED_TRACK_OWNER_ONLY"
                    if segment.speaker_id is None
                    else "VERIFIED_OR_DECLARED"
                )
            if raw_seg.get("clock_status") is not None:
                item["clock_status"] = raw_seg.get("clock_status")
            if raw_seg.get("uncertainty_ms") is not None:
                item["uncertainty_ms"] = raw_seg.get("uncertainty_ms")
        if meeting_started_at is not None:
            item["utterance_at"] = (
                meeting_started_at + timedelta(milliseconds=segment.start_ms)
            ).isoformat()
        dialogue.append(item)

    workspace_context = source.get("workspaceContext")
    if transcript_coverage is not None:
        base_ctx = (
            dict(workspace_context)
            if isinstance(workspace_context, dict)
            else {"tasks": [], "events": []}
        )
        base_ctx["transcript_coverage"] = transcript_coverage
        workspace_context = base_ctx

    live = source.get("analysisMode") == "live"
    if live and isinstance(source.get("contextSegments"), list):
        workspace_context = {
            **(workspace_context if isinstance(workspace_context, dict) else {}),
            "preceding_context": source["contextSegments"],
        }
    result_fields = {
        "meeting_id": meeting_id,
        "transcripts": transcripts,
        "assistant_status": "not_requested",
        "profile": profile,
    }
    result = (
        LiveTranscriptAnalysisResult(**result_fields, technical_suggestions=[])
        if live
        else AudioAnalysisResult(**result_fields)
    )
    agent = None
    try:
        agent = agent_factory(profile)
        structured = agent.analyze_meeting(
            meeting_id=meeting_id,
            transcripts=transcripts,
            dialogue=dialogue,
            meeting_started_at=meeting_started_at,
            workspace_context=workspace_context,
            **({"include_technical_suggestions": True} if live else {}),
            **({"pending_cards": source["pendingCards"]} if live and isinstance(source.get("pendingCards"), list) else {}),
        )
        result.thought_summary = structured.thought_summary
        result.proposal_batch = structured.proposal_batch
        result.assistant_response = structured.markdown_response
        if isinstance(result, LiveTranscriptAnalysisResult):
            result.technical_suggestions = structured.technical_suggestions
            if isinstance(source.get("pendingCards"), list):
                result.draft_updates = structured.draft_updates
                result.draft_context_stats = structured.draft_context_stats
            result.llm_provider = getattr(agent, "provider", None)
            result.llm_response_id = getattr(agent, "last_response_id", None)
            result.llm_input_tokens = getattr(agent, "last_input_tokens", None)
            if result.llm_provider == "gemini":
                result.gemini_response_id = result.llm_response_id
        result.assistant_status = "completed"
    except AgentError as exc:
        result.assistant_status = "failed"
        result.assistant_error = str(exc)
        if isinstance(result, LiveTranscriptAnalysisResult) and isinstance(exc, PromptBudgetError):
            result.assistant_error_code = "input_budget_exceeded"
    finally:
        if agent is not None:
            agent.close()
    return result


def analyze_insights_payload(payload: dict, *, agent_factory=proposal_agent) -> dict:
    mode = payload["analysisMode"]
    if mode in {"live_recap", "final_recap"}:
        fields = ("previousRecap", "segments", "partial", "outputLanguage", "agenda", "workspace_context")
    elif mode == "project_advice":
        fields = (
            "question", "recap", "segments", "meeting", "project", "workspace",
            "partial", "outputLanguage", "documentEvidence", "previousExchange", "requestTime", "chartOptions",
        )
    else:
        raise ValueError(f"Unsupported live insight mode: {mode}")
    context = {key: payload[key] for key in fields if key in payload}
    agent = None
    try:
        agent = agent_factory("deep" if mode == "final_recap" else "fast")
        output = agent.analyze_live_insight(mode, context)
        optional_fields = ("diagram", "view", "chart") if mode == "project_advice" else ("reaction",)
        omit = {key for key in optional_fields if getattr(output, key, None) is None}
        return {"status": "completed", "output": output.model_dump(mode="json", by_alias=True, exclude=omit)}
    except AgentError:
        return {"status": "failed"}
    finally:
        if agent is not None:
            agent.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-file", type=Path, default=None)
    args = parser.parse_args()
    if args.input_file is not None:
        raw = args.input_file.read_text(encoding="utf-8")
    else:
        # Express writes UTF-8 JSON even when the Windows pipe uses another encoding.
        raw = sys.stdin.buffer.read().decode("utf-8")
    payload = json.loads(raw)
    if payload.get("analysisMode") in {"live_recap", "final_recap", "project_advice"}:
        result = analyze_insights_payload(payload)
    else:
        result = analyze_transcript_payload(payload).model_dump(mode="json")
    sys.stdout.buffer.write(
        json.dumps(result, ensure_ascii=False).encode("utf-8")
    )


if __name__ == "__main__":
    main()
