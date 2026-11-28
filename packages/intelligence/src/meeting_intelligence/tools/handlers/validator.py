"""Deterministic post-generation normalization and validation for canonical v0.1 proposals."""

import re
import unicodedata
import uuid
from datetime import datetime

from meeting_contracts.models.proposals import ProposalBatch, ProposalDraft, SourceRef
from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.tools.definitions.proposals import LlmProposalEnvelope

_SELF_ASSIGNMENT_RE = re.compile(
    r"\bgiao cho (?:toi|tao)\b|"
    r"\b(?:toi|tao) (?:se (?:phai )?|phai |tu |nhan )(?:tu )?"
    r"(?:hoan thanh|nop|quay|viet|lam|sua|ra soat|kiem tra|gui|phu trach|xu ly|chuan bi|cap nhat|review|test)\b"
)

_GENERIC_SPEAKER_RE = re.compile(r"^speaker\s*\d+(?:\s*\(est\.\))?$", re.IGNORECASE)


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.utcoffset() is not None else None


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    output: list[str] = []
    for item in items:
        cleaned = item.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            output.append(cleaned)
    return output


def normalize_proposal_batch(
    envelope: LlmProposalEnvelope,
    *,
    meeting_id: str,
    transcripts: list[TranscriptSegment] | None = None,
    workspace_context: dict | None = None,
    meeting_started_at: datetime | None = None,
    live_dialogue: list[dict] | None = None,
) -> ProposalBatch:
    segment_revisions = {
        seg.segment_id: seg.revision for seg in (transcripts or [])
    }
    segment_texts = {seg.segment_id: seg.text for seg in (transcripts or [])}
    provisional_segment_ids = {
        seg.segment_id for seg in (transcripts or []) if not seg.is_final
    }
    transcript_coverage = (
        workspace_context.get("transcript_coverage")
        if isinstance(workspace_context, dict)
        else None
    )
    new_dialogue = live_dialogue or []
    mic_owners = {
        row["segment_id"]: row.get("track_owner_participant_id")
        for row in new_dialogue
        if row.get("segment_id") and row.get("track_id") and row.get("is_final", True)
    }
    unmapped_revisions = {}
    if isinstance(transcript_coverage, dict):
        for item in transcript_coverage.get("unmapped_segments") or []:
            if not isinstance(item, dict) or item.get("disposition") == "RETRACTED":
                continue
            segment_id = str(item.get("segment_id") or "").strip()
            if segment_id:
                unmapped_revisions[segment_id] = max(1, int(item.get("revision") or 1))
                segment_texts.setdefault(segment_id, str(item.get("text") or ""))
                if item.get("status") == "PARTIAL" or item.get("is_final") is False:
                    provisional_segment_ids.add(segment_id)
                elif live_dialogue is not None and item.get("status") == "FINAL":
                    mic_owners[segment_id] = item.get("track_owner_participant_id")
    directory = (workspace_context or {}).get("participant_directory") or {}
    known_task_ids = {
        str(item.get("id"))
        for item in (workspace_context or {}).get("tasks", [])
        if isinstance(item, dict) and item.get("id")
    }
    known_event_ids = {
        str(item.get("id"))
        for item in (workspace_context or {}).get("events", [])
        if isinstance(item, dict) and item.get("id")
    }

    normalized_proposals: list[ProposalDraft] = []
    used_ids: set[str] = set()

    for index, raw in enumerate(envelope.proposals, start=1):
        candidate_id = (raw.proposal_id or "").strip() or f"{meeting_id}-prop-{index:02d}"
        if candidate_id in used_ids:
            candidate_id = f"{candidate_id}-{index:02d}"
        used_ids.add(candidate_id)

        missing = list(raw.missing_fields or [])
        status = raw.status

        # Validate source references against authoritative segments when supplied.
        refs: list[SourceRef] = []
        cites_unmapped_clock = False
        for ref in raw.source_refs:
            seg_id = (ref.segment_id or "").strip()
            if not seg_id:
                continue
            if seg_id in segment_revisions:
                revision = segment_revisions[seg_id]
            elif seg_id in unmapped_revisions:
                revision = unmapped_revisions[seg_id]
                cites_unmapped_clock = True
            elif transcripts is not None or transcript_coverage is not None:
                missing.append("source_refs")
                continue
            else:
                revision = max(1, int(ref.revision or 1))
            if ref.revision is not None and ref.revision != revision:
                missing.append("source_revision")
            quote = ref.quote.strip() if ref.quote and ref.quote.strip() else None
            if quote and seg_id in segment_texts and quote not in segment_texts[seg_id]:
                missing.append("source_quote")
                status = "needs_clarification"
                continue
            refs.append(SourceRef(segment_id=seg_id, revision=revision, quote=quote))

        if not refs:
            missing.append("source_refs")
            status = "needs_clarification"
        else:
            if cites_unmapped_clock:
                missing.append("validated_clock")
                status = "needs_clarification"
            if any(r.segment_id in provisional_segment_ids for r in refs):
                missing.append("final_transcript")
                status = "needs_clarification"

        # Validate target_id for update_* and cancel_* operations.
        target_id = raw.target_id.strip() if raw.target_id and raw.target_id.strip() else None
        if raw.operation in {"update_task", "cancel_task"}:
            if not target_id or (workspace_context is not None and target_id not in known_task_ids):
                missing.append("target_id")
                status = "needs_clarification"
        elif raw.operation in {"update_event", "cancel_event"}:
            if not target_id or (workspace_context is not None and target_id not in known_event_ids):
                missing.append("target_id")
                status = "needs_clarification"

        # Validate task & event timestamps.
        deadline = raw.deadline.strip() if raw.deadline and raw.deadline.strip() else None
        if deadline and _parse_iso_datetime(deadline) is None:
            deadline = None
            missing.append("deadline")
            status = "needs_clarification"

        start = raw.start.strip() if raw.start and raw.start.strip() else None
        end = raw.end.strip() if raw.end and raw.end.strip() else None
        start_dt = _parse_iso_datetime(start)
        end_dt = _parse_iso_datetime(end)

        if start and start_dt is None:
            start = None
            missing.append("start")
            status = "needs_clarification"
        if end and end_dt is None:
            end = None
            missing.append("end")
            status = "needs_clarification"

        if raw.operation == "create_event":
            if start_dt is None:
                missing.append("start")
                status = "needs_clarification"
            if end_dt is None:
                missing.append("end")
                status = "needs_clarification"

        if start_dt is not None and end_dt is not None and end_dt <= start_dt:
            missing.append("end_after_start")
            status = "needs_clarification"

        owner = raw.owner.strip() if raw.owner and raw.owner.strip() else None
        if owner and _GENERIC_SPEAKER_RE.match(owner):
            owner = None
            missing.append("owner")
            status = "needs_clarification"

        if not owner and raw.operation == "create_task":
            candidates = set()
            for ref in refs:
                email = str(mic_owners.get(ref.segment_id) or "").lower()
                member = directory.get(email) if email else None
                if not isinstance(member, dict) or ref.segment_id in provisional_segment_ids:
                    continue
                folded = unicodedata.normalize("NFD", segment_texts[ref.segment_id].lower())
                words = " ".join(re.findall(r"[a-z]+", "".join(c for c in folded if not unicodedata.combining(c))))
                if _SELF_ASSIGNMENT_RE.search(words):
                    candidates.add(f"{member['name']} <{email}>" if member.get("name") else email)
            if len(candidates) == 1:
                owner = candidates.pop()
                missing.append("owner")

        missing = _dedupe(missing)
        if missing:
            status = "needs_clarification"

        normalized_proposals.append(
            ProposalDraft(
                proposal_id=candidate_id,
                operation=raw.operation,
                target_id=target_id,
                target_version=raw.target_version if raw.target_version and raw.target_version >= 1 else None,
                title=(raw.title or "").strip() or f"Untitled {raw.operation.replace('_', ' ')}",
                description=raw.description.strip() if raw.description and raw.description.strip() else None,
                owner=owner,
                deadline=deadline,
                start=start,
                end=end,
                participants=_dedupe(raw.participants or []),
                location=raw.location.strip() if raw.location and raw.location.strip() else None,
                source_refs=refs,
                missing_fields=missing,
                status=status,
            )
        )

    questions = _dedupe(envelope.questions or [])
    summary = (envelope.summary or "").strip() or "Analysis completed."

    if not normalized_proposals:
        result_type = "needs_clarification" if questions else "no_change"
    elif all(item.status == "needs_clarification" for item in normalized_proposals):
        result_type = "needs_clarification"
    else:
        result_type = "proposals"

    return ProposalBatch(
        meeting_id=meeting_id,
        request_id=f"req-{uuid.uuid4().hex[:12]}",
        result=result_type,
        summary=summary,
        proposals=normalized_proposals,
        questions=questions,
    )


def render_batch_markdown(batch: ProposalBatch) -> str:
    lines = [batch.summary]
    if batch.proposals:
        lines.append("\n### Action Proposals")
        for item in batch.proposals:
            label = item.operation.upper().replace("_", " ")
            state = "Ready" if item.status == "ready" else "Needs clarification"
            details: list[str] = []
            if item.owner:
                details.append(f"Owner: {item.owner}")
            if item.deadline:
                details.append(f"Deadline: {item.deadline}")
            if item.start:
                details.append(f"Start: {item.start}")
            if item.end:
                details.append(f"End: {item.end}")
            if item.participants:
                details.append(f"Participants: {', '.join(item.participants)}")
            if item.target_id:
                details.append(f"Target: {item.target_id}")
            if item.missing_fields:
                details.append(f"Missing: {', '.join(item.missing_fields)}")
            refs = ", ".join(ref.segment_id for ref in item.source_refs)
            meta = " · ".join(details)
            suffix = f" ({meta})" if meta else ""
            cite = f" [{refs}]" if refs else ""
            lines.append(f"- **[{label} · {state}] {item.title}**{suffix}{cite}")
    if batch.questions:
        lines.append("\n### Clarification Questions")
        for question in batch.questions:
            lines.append(f"- {question}")
    return "\n".join(lines)
