"""Mandatory curation pipeline and post-processing script gate before Studio import."""

import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from meeting_intelligence.ml.data import file_sha256
from meeting_intelligence.ports.chat import AgentError
from meeting_labeler.curation.dedup import CrossSourceDeduplicator
from meeting_labeler.curation.judge import BudgetExhaustedError, GeminiSourceJudge
from meeting_labeler.curation.pii import (
    NORMALIZER_VERSION,
    check_language_compatibility,
    estimate_code_ratio,
    normalize_and_redact_turn,
    pseudonymize_speaker,
    scan_outbound_pii_risk,
    verify_allowed_transforms,
)
from meeting_labeler.curation.schema import (
    CuratedConversation,
    CuratedTurn,
    CurationConfig,
    CurationStratum,
    QuarantineRecord,
    SourceJudgeVerdict,
    SourceMapEntry,
    SpeakerStatus,
    Split,
)

_RAW_HTML_LEAK_RE = re.compile(r"<(?:div|p|span|br|table|tr|td|script|style|html|body)\b", re.I)
_SUMMARY_PROSE_RE = re.compile(
    r"(?i)^(?:biên\s*bản\s*cuộc\s*họp|hội\s*nghị\s*đã\s*nghe|cuộc\s*họp\s*thống\s*nhất"
    r"|kết\s*thúc\s*vào\s*lúc\s*\d|các\s*bên\s*cùng\s*thống\s*nhất\s*ký\s*tên)"
)
_WORK_SIGNAL_RE = re.compile(
    r"(?i)\b(?:lịch\s*họp|cuộc\s*họp|biên\s*bản|deadline|hạn\s*chót|hạn\s*nộp|phân\s*công"
    r"|phụ\s*trách|giao\s*việc|kế\s*hoạch|dời\s*lịch|hoãn|hủy|thứ\s*[2-7]|tuần\s*sau|sprint"
    r"|báo\s*cáo|dự\s*án|nhiệm\s*vụ|tiến\s*độ|xác\s*nhận\s*lịch|checklist|timeline|milestone)\b"
)


def stable_split(family_id: str) -> Split:
    bucket = int(hashlib.sha256(family_id.encode("utf-8")).hexdigest()[:8], 16) % 100
    return "train" if bucket < 70 else "validation" if bucket < 85 else "test"


def deterministic_ratio_hit(key: str, salt: str, ratio: float) -> bool:
    if ratio <= 0.0:
        return False
    if ratio >= 1.0:
        return True
    value = int(hashlib.sha256(f"{salt}:{key}".encode("utf-8")).hexdigest()[:8], 16)
    return (value % 10_000) < int(round(ratio * 10_000))


def _timestamp_seconds(ts: str) -> float | None:
    value = ts.strip()
    if not value:
        return None
    parts = value.split(":")
    if len(parts) in {2, 3} and all(p.replace(".", "", 1).isdigit() for p in parts):
        nums = [float(p) for p in parts]
        return nums[0] * 60 + nums[1] if len(nums) == 2 else nums[0] * 3600 + nums[1] * 60 + nums[2]
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


@dataclass
class RawTurnInput:
    speaker: str
    text: str
    speaker_status: SpeakerStatus = "verified_source"
    timestamp: str = ""
    parent_turn_id: str | None = None


@dataclass
class RawConversationInput:
    source: str
    source_id: str
    source_revision: str
    raw_relpath: str
    raw_record_key: str
    title: str
    language: str
    turns: list[RawTurnInput]
    canonical_family_id: str = ""
    native_split: Split | None = None
    meeting_date: str = ""
    strip_html: bool = False
    pseudonymize_authors: bool = False
    redact_handles: bool = True
    extra_review_flags: list[str] = field(default_factory=list)


def has_work_or_schedule_hint(candidate: RawConversationInput) -> bool:
    sample_text = candidate.title + "\n" + "\n".join(t.text for t in candidate.turns[:12])
    return bool(_WORK_SIGNAL_RE.search(sample_text))


def is_narrative_summary_prose(turns: list[CuratedTurn]) -> bool:
    if len(turns) < 2:
        return True
    joined = "\n".join(t.text for t in turns[:3]).strip()
    if _SUMMARY_PROSE_RE.search(joined):
        distinct_speakers = {t.speaker for t in turns if t.speaker not in {"Transcript", "Unverified"}}
        if len(distinct_speakers) < 2:
            return True
    if all(t.speaker == "Transcript" for t in turns):
        return True
    return False


def validate_curated_record_gate(
    conv: CuratedConversation,
    raw: RawConversationInput,
    source_maps: list[SourceMapEntry],
    config: CurationConfig,
) -> list[str]:
    """Mandatory deterministic post-processing checks before a record can enter accepted/."""
    reasons: list[str] = []
    if len(conv.turns) < config.gate.min_turns:
        reasons.append("too_few_turns")
    if len(conv.turns) != len(raw.turns) or len(source_maps) != len(conv.turns):
        reasons.append("turn_count_mismatch_with_source_map")
        return reasons

    seen_ids: set[str] = set()
    prev_ts: float | None = None
    for idx, (turn, raw_turn, smap) in enumerate(
        zip(conv.turns, raw.turns, source_maps, strict=True)
    ):
        expected_id = f"t{idx:05d}"
        if turn.id != expected_id or smap.turn_id != turn.id:
            reasons.append("non_monotonic_turn_id")
        if not turn.text.strip():
            reasons.append("empty_turn_text")
        if _RAW_HTML_LEAK_RE.search(turn.text):
            reasons.append("uncleaned_html_markup")
        if any(ord(ch) < 32 and ch not in ("\n", "\t") for ch in turn.text):
            reasons.append("control_character_leak")
        if turn.parent_turn_id is not None and turn.parent_turn_id not in seen_ids:
            reasons.append("missing_parent_context")
        seen_ids.add(turn.id)

        ts_val = _timestamp_seconds(turn.timestamp)
        if ts_val is not None:
            if prev_ts is not None and ts_val + 1e-6 < prev_ts:
                reasons.append("non_monotonic_timestamp")
            prev_ts = ts_val

        raw_hash = hashlib.sha256(raw_turn.text.encode("utf-8")).hexdigest()
        derived_hash = hashlib.sha256(turn.text.encode("utf-8")).hexdigest()
        if smap.raw_sha256 != raw_hash or smap.derived_sha256 != derived_hash:
            reasons.append("source_map_hash_mismatch")
        if not verify_allowed_transforms(
            raw_turn.text, turn.text, smap.transforms_applied, smap.redaction_spans
        ):
            reasons.append("unauthorized_text_mutation")

    if is_narrative_summary_prose(conv.turns):
        reasons.append("summary_prose_not_verbatim_dialogue")

    combined_text = "\n".join(t.text for t in conv.turns)
    if not check_language_compatibility(combined_text, conv.language):
        reasons.append("language_incompatible")
    if estimate_code_ratio(combined_text) > config.gate.max_code_ratio:
        reasons.append("excessive_code_or_log_ratio")

    return sorted(set(reasons))


def curate_candidates(
    candidates: list[RawConversationInput],
    *,
    config: CurationConfig,
    deduplicator: CrossSourceDeduplicator,
    judge: GeminiSourceJudge | None = None,
    allowed_variant_families: set[str] | None = None,
) -> tuple[list[CuratedConversation], list[SourceMapEntry], list[QuarantineRecord], dict]:
    accepted: list[CuratedConversation] = []
    accepted_maps: list[SourceMapEntry] = []
    quarantined: list[QuarantineRecord] = []
    stats = Counter()
    budget_exhausted = False

    for raw in candidates:
        stats["total_seen"] += 1
        if len(raw.turns) < config.gate.min_turns:
            stats["quarantined_pre_clean"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="pre_clean",
                    reason_codes=["too_few_turns"],
                    detail=f"Candidate has {len(raw.turns)} turn(s); minimum is {config.gate.min_turns}",
                    preview_title=raw.title[:160],
                    turn_count=len(raw.turns),
                )
            )
            continue

        speaker_map: dict[str, str] = {}
        curated_turns: list[CuratedTurn] = []
        turn_maps: list[SourceMapEntry] = []
        empty_after_clean = False
        conv_family = raw.canonical_family_id or f"{raw.source}:{raw.source_id}"
        split: Split = raw.native_split or stable_split(conv_family)
        conv_id = hashlib.sha256(
            f"{raw.source}:{raw.source_revision}:{config.derivation_version}:{raw.source_id}".encode(
                "utf-8"
            )
        ).hexdigest()[:24]

        for idx, raw_turn in enumerate(raw.turns):
            derived_text, transforms, spans = normalize_and_redact_turn(
                raw_turn.text,
                strip_html=raw.strip_html,
                redact_handles=raw.redact_handles,
                handle_map=speaker_map,
            )
            if not derived_text.strip():
                empty_after_clean = True
                break
            if raw_turn.speaker_status in {"unknown", "diarized_unverified"}:
                speaker_name = raw_turn.speaker.strip() or "Unverified"
            elif raw.pseudonymize_authors:
                speaker_name = pseudonymize_speaker(raw_turn.speaker, speaker_map)
            else:
                speaker_name = raw_turn.speaker.strip() or "Unverified"
            turn_id = f"t{idx:05d}"
            curated_turns.append(
                CuratedTurn(
                    id=turn_id,
                    speaker=speaker_name,
                    speaker_status=raw_turn.speaker_status,
                    text=derived_text,
                    timestamp=raw_turn.timestamp.strip(),
                    parent_turn_id=raw_turn.parent_turn_id,
                )
            )
            turn_maps.append(
                SourceMapEntry(
                    conversation_id=conv_id,
                    turn_id=turn_id,
                    source=raw.source,
                    raw_relpath=raw.raw_relpath,
                    raw_record_key=raw.raw_record_key,
                    raw_turn_index=idx,
                    raw_sha256=hashlib.sha256(raw_turn.text.encode("utf-8")).hexdigest(),
                    derived_sha256=hashlib.sha256(derived_text.encode("utf-8")).hexdigest(),
                    normalizer_version=NORMALIZER_VERSION,
                    transforms_applied=transforms,
                    redaction_spans=spans,
                )
            )

        if empty_after_clean:
            stats["quarantined_pre_clean"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="pre_clean",
                    reason_codes=["empty_turn_after_normalization"],
                    detail="At least one turn became empty after normalization/redaction",
                    preview_title=raw.title[:160],
                    turn_count=len(raw.turns),
                )
            )
            continue

        # Local structural/prose/language/code check BEFORE dedup & outbound AI
        # so malformed or narrative-summary records never pollute dedup or burn Flash tokens.
        try:
            draft_conv = CuratedConversation(
                id=conv_id,
                source=raw.source,
                source_id=raw.source_id,
                source_revision=raw.source_revision,
                derivation_version=config.derivation_version,
                group_id=conv_family,
                canonical_family_id=conv_family,
                title=raw.title.strip() or f"{raw.source}:{raw.source_id}",
                language=raw.language,
                split=split,
                meeting_date=raw.meeting_date,
                turns=curated_turns,
            )
        except ValueError as exc:
            stats["quarantined_script_gate"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="script_gate",
                    reason_codes=["schema_validation_failed"],
                    detail=str(exc),
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        pre_gate_failures = validate_curated_record_gate(draft_conv, raw, turn_maps, config)
        if pre_gate_failures:
            stats["quarantined_script_gate"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="script_gate",
                    reason_codes=pre_gate_failures,
                    detail="Failed local structural/content gate: " + ", ".join(pre_gate_failures),
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        # Dedup & family resolution runs BEFORE outbound AI so duplicates never burn API tokens!
        dedup = deduplicator.check_and_register(
            source=raw.source,
            source_id=raw.source_id,
            title=raw.title,
            utterances=[t.text for t in curated_turns],
            canonical_family_id=conv_family,
            split=split,
            allowed_variant_families=allowed_variant_families,
        )
        if dedup.action == "duplicate":
            stats["quarantined_dedup"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="dedup",
                    reason_codes=[dedup.reason_code],
                    detail=(
                        f"Duplicate (sim={dedup.similarity}) of {dedup.matched_ref_id}"
                    ),
                    duplicate_of=dedup.matched_ref_id,
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        conv_family = dedup.canonical_family_id or conv_family
        split = dedup.enforced_split or split  # type: ignore[assignment]

        review_flags = list(raw.extra_review_flags)
        if any(t.speaker_status in {"unknown", "diarized_unverified"} for t in curated_turns):
            review_flags.append("unverified_speaker")

        # Outbound PII pre-flight check (mandatory before any external AI call)
        joined_derived = "\n".join(f"{t.speaker}: {t.text}" for t in curated_turns)
        pii_risks = scan_outbound_pii_risk(joined_derived)
        outbound_allowed = config.outbound_ai_policy.get(raw.source, False)

        if pii_risks:
            stats["quarantined_pii_preflight"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="pii_preflight",
                    reason_codes=pii_risks,
                    detail="Blocked by local high-recall PII suspicion scanner prior to AI/IDE",
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        # Determine if this validation/test family is protected from Judge selection bias
        is_eval_independent = split in {"validation", "test"} and deterministic_ratio_hit(
            conv_family, "eval-judge-independent", config.ai_judge.eval_judge_independent_ratio
        )

        verdict: SourceJudgeVerdict | None = None
        judge_model = ""
        judge_prompt_version = ""
        stratum: CurationStratum = (
            "judge_independent_eval" if is_eval_independent else "unfiltered_local"
        )

        if judge is not None and outbound_allowed and not budget_exhausted:
            try:
                verdict, v_flags = judge.evaluate_isolated(
                    source=raw.source,
                    source_id=raw.source_id,
                    title=raw.title,
                    language=raw.language,
                    turns=curated_turns,
                )
                review_flags.extend(v_flags)
                if verdict is not None:
                    judge_model = judge.config.model
                    judge_prompt_version = judge.config.prompt_version
            except BudgetExhaustedError:
                budget_exhausted = True
                review_flags.append("judge_skipped_budget_ceiling")
                stats["judge_budget_skipped"] += 1
            except AgentError:
                # API errors must NEVER become automatic rejections; route to review queue.
                review_flags.append("judge_api_error_needs_review")
                stats["judge_api_errors"] += 1
        elif judge is not None and not outbound_allowed:
            stats["outbound_ai_disallowed_local_only"] += 1

        if verdict is not None and not is_eval_independent:
            if verdict.decision == "reject":
                stats["quarantined_ai_judge"] += 1
                quarantined.append(
                    QuarantineRecord(
                        source=raw.source,
                        source_id=raw.source_id,
                        raw_relpath=raw.raw_relpath,
                        stage="ai_judge",
                        reason_codes=["judge_rejected"],
                        detail=verdict.decision_reason,
                        judge_verdict=verdict,
                        preview_title=raw.title[:160],
                        turn_count=len(curated_turns),
                    )
                )
                continue
            if verdict.decision == "needs_review":
                stratum = "needs_human_review"
            elif (
                verdict.decision == "accept_action_rich"
                and verdict.relevance_score >= config.ai_judge.min_relevance_score
            ):
                stratum = "action_enriched"
            else:
                if deterministic_ratio_hit(
                    conv_family, "general-dialogue-quota", config.ai_judge.general_dialogue_ratio
                ):
                    stratum = "general_dialogue"
                else:
                    stats["quarantined_general_quota"] += 1
                    quarantined.append(
                        QuarantineRecord(
                            source=raw.source,
                            source_id=raw.source_id,
                            raw_relpath=raw.raw_relpath,
                            stage="ai_judge",
                            reason_codes=["outside_general_dialogue_sample_quota"],
                            detail=verdict.decision_reason,
                            judge_verdict=verdict,
                            preview_title=raw.title[:160],
                            turn_count=len(curated_turns),
                        )
                    )
                    continue

        try:
            curated_conv = CuratedConversation(
                id=conv_id,
                source=raw.source,
                source_id=raw.source_id,
                source_revision=raw.source_revision,
                derivation_version=config.derivation_version,
                group_id=conv_family,
                canonical_family_id=conv_family,
                title=raw.title.strip() or f"{raw.source}:{raw.source_id}",
                language=raw.language,
                split=split,
                meeting_date=raw.meeting_date,
                curation_stratum=stratum,
                judge_verdict=verdict,
                judge_model=judge_model,
                judge_prompt_version=judge_prompt_version,
                review_flags=sorted(set(review_flags)),
                turns=curated_turns,
            )
        except ValueError as exc:
            stats["quarantined_script_gate"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="script_gate",
                    reason_codes=["schema_validation_failed"],
                    detail=str(exc),
                    judge_verdict=verdict,
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        gate_failures = validate_curated_record_gate(curated_conv, raw, turn_maps, config)
        if gate_failures:
            stats["quarantined_script_gate"] += 1
            quarantined.append(
                QuarantineRecord(
                    source=raw.source,
                    source_id=raw.source_id,
                    raw_relpath=raw.raw_relpath,
                    stage="script_gate",
                    reason_codes=gate_failures,
                    detail="Failed mandatory post-processing script gate: " + ", ".join(gate_failures),
                    judge_verdict=verdict,
                    preview_title=raw.title[:160],
                    turn_count=len(curated_turns),
                )
            )
            continue

        accepted.append(curated_conv)
        accepted_maps.extend(turn_maps)
        stats["accepted"] += 1
        stats[f"stratum_{curated_conv.curation_stratum}"] += 1

    return accepted, accepted_maps, quarantined, dict(stats)


def write_curated_outputs(
    output_dir: Path,
    *,
    source: str,
    raw_receipt_path: Path,
    curation_config_path: Path,
    config: CurationConfig,
    push_allowed: bool,
    accepted: list[CuratedConversation],
    source_maps: list[SourceMapEntry],
    quarantined: list[QuarantineRecord],
    stats: dict,
    budget_summary: dict | None = None,
) -> Path:
    accepted_dir = output_dir / "accepted"
    quarantine_dir = output_dir / "quarantine"
    accepted_dir.mkdir(parents=True, exist_ok=True)
    quarantine_dir.mkdir(parents=True, exist_ok=True)

    conv_file = accepted_dir / "conversations.jsonl"
    smap_file = accepted_dir / "source_map.jsonl"
    quar_file = quarantine_dir / "records.jsonl"

    conv_file.write_text(
        "".join(row.model_dump_json() + "\n" for row in accepted), encoding="utf-8"
    )
    smap_file.write_text(
        "".join(row.model_dump_json() + "\n" for row in source_maps), encoding="utf-8"
    )
    quar_file.write_text(
        "".join(row.model_dump_json() + "\n" for row in quarantined), encoding="utf-8"
    )

    reason_counts = Counter(code for row in quarantined for code in row.reason_codes)
    quarantine_summary = {
        "schema_version": "1.0",
        "source": source,
        "quarantined_records": len(quarantined),
        "reason_counts": dict(sorted(reason_counts.items())),
        "files": {"records.jsonl": file_sha256(quar_file)},
    }
    (quarantine_dir / "quarantine_summary.json").write_text(
        json.dumps(quarantine_summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    manifest = {
        "schema_version": "1.0",
        "gate_passed": True,
        "source": source,
        "derivation_version": config.derivation_version,
        "normalizer_version": NORMALIZER_VERSION,
        "push_allowed": push_allowed,
        "raw_receipt_sha256": file_sha256(raw_receipt_path),
        "curation_config_sha256": file_sha256(curation_config_path),
        "accepted_conversations": len(accepted),
        "source_map_entries": len(source_maps),
        "quarantined_conversations": len(quarantined),
        "statistics": stats,
        "budget_usage": budget_summary or {},
        "files": {
            "conversations.jsonl": file_sha256(conv_file),
            "source_map.jsonl": file_sha256(smap_file),
        },
    }
    manifest_path = accepted_dir / "accepted_manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return manifest_path
