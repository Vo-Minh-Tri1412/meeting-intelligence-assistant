"""Standalone clean-transcript analysis job for independent Gemini testing (0 ASR wait)."""

import argparse
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

from meeting_api.orchestration.audio_analysis import AudioAnalysisResult, gemini_agent
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.tools.definitions.live_advice import TechnicalSuggestion

TIMESTAMP_LINE_RE = re.compile(
    r"^\s*(?:\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]\s*)?(?:([A-Za-zÀ-ỹ0-9_ .@-]{1,40})\s*:\s+)?(.+?)\s*$"
)


class LiveTranscriptAnalysisResult(AudioAnalysisResult):
    technical_suggestions: list[TechnicalSuggestion]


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


def parse_transcript_input(
    meeting_id: str,
    *,
    raw_text: str | None = None,
    segments_data: list[dict] | None = None,
) -> list[TranscriptSegment]:
    if segments_data:
        built: list[TranscriptSegment] = []
        for idx, item in enumerate(segments_data):
            if str(item.get("disposition") or "CURRENT").upper() == "RETRACTED":
                continue
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            start_raw = item.get("start_ms")
            start_ms = max(0, int(round(float(start_raw)))) if start_raw is not None else idx * 5000
            end_raw = item.get("end_ms")
            end_ms = (
                max(start_ms, int(round(float(end_raw))))
                if end_raw is not None
                else start_ms + 4000
            )
            speaker = (
                str(item.get("speaker_id") or item.get("participant_id") or "").strip() or None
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


def analyze_transcript_payload(payload: dict, *, agent_factory=gemini_agent) -> AudioAnalysisResult:
    meeting_id = (
        str(payload.get("meetingId") or payload.get("meeting_id") or "transcript-lab").strip()
        or "transcript-lab"
    )
    profile = payload.get("profile") if payload.get("profile") in {"fast", "deep"} else "deep"
    meeting_started_at = parse_started_at(payload.get("meetingStartedAt"))
    transcripts = parse_transcript_input(
        meeting_id,
        raw_text=payload.get("rawText"),
        segments_data=payload.get("segments"),
    )
    if not transcripts:
        return AudioAnalysisResult(
            meeting_id=meeting_id,
            transcripts=[],
            assistant_status="no_speech",
            profile=profile,
        )

    dialogue = []
    for segment in transcripts:
        item = segment.model_dump(
            include={"segment_id", "revision", "start_ms", "end_ms", "speaker_id", "text"}
        )
        if meeting_started_at is not None:
            item["utterance_at"] = (
                meeting_started_at + timedelta(milliseconds=segment.start_ms)
            ).isoformat()
        dialogue.append(item)

    live = payload.get("analysisMode") == "live"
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
            workspace_context=payload.get("workspaceContext"),
            **({"include_technical_suggestions": True} if live else {}),
        )
        result.thought_summary = structured.thought_summary
        result.proposal_batch = structured.proposal_batch
        result.assistant_response = structured.markdown_response
        if isinstance(result, LiveTranscriptAnalysisResult):
            result.technical_suggestions = structured.technical_suggestions
        result.assistant_status = "completed"
    except AgentError as exc:
        result.assistant_status = "failed"
        result.assistant_error = str(exc)
    finally:
        if agent is not None:
            agent.close()
    return result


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
    result = analyze_transcript_payload(payload)
    sys.stdout.buffer.write(
        json.dumps(result.model_dump(mode="json"), ensure_ascii=False).encode("utf-8")
    )


if __name__ == "__main__":
    main()
