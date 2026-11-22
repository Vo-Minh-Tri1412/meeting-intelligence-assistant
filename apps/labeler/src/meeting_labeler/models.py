"""Conversation positions, dual-axis AI confidence, context snapshots, and provenance."""

import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Label = Literal["non", "fast", "deep"]
WINDOW_SOURCE = "router_live_window"
WINDOW_TURN = "window"
Split = Literal["train", "validation", "test"]
SpeakerStatus = Literal["verified_source", "thread_author", "diarized_unverified", "unknown"]
ContextSufficiency = Literal["sufficient", "partial", "insufficient"]


class Turn(BaseModel):
    id: str = Field(min_length=1)
    speaker: str
    text: str = Field(min_length=1)
    timestamp: str = ""
    speaker_status: SpeakerStatus = "verified_source"
    parent_turn_id: str | None = None


class Conversation(BaseModel):
    id: str
    source: str
    source_id: str
    source_revision: str
    title: str
    language: str
    split: Split
    group_id: str = ""
    meeting_date: str = ""
    derivation_version: str = ""
    canonical_family_id: str = ""
    curation_stratum: str = ""
    curation_meta: dict = Field(default_factory=dict)
    review_flags: list[str] = Field(default_factory=list)
    turns: list[Turn] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_turns(self) -> "Conversation":
        if len({turn.id for turn in self.turns}) != len(self.turns):
            raise ValueError("Duplicate turn IDs")
        return self


class Anchor(BaseModel):
    model_config = ConfigDict(extra="forbid")
    turn_id: str
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    expected_revision: int = Field(default=0, ge=0)


class HumanLabel(Anchor):
    label: Label
    actor: str = Field(min_length=1, max_length=100)
    reason: str = Field(default="", max_length=4000)


class RemoveLabel(Anchor):
    actor: str = Field(min_length=1, max_length=100)


class EvidenceRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    turn_id: str = Field(min_length=1, max_length=64)
    quote: str = Field(min_length=1, max_length=500)


class AISuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Label
    reason: str = Field(min_length=1, max_length=4000)
    call_confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    effort_confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    uncertainty_reason: str = Field(default="", max_length=2000)
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)
    context_sufficiency: ContextSufficiency = "sufficient"


class ContextSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    conversation_id: str
    source: str
    source_id: str
    source_revision: str
    derivation_version: str = ""
    context_policy: Literal["prefix-through-anchor-v1"] = "prefix-through-anchor-v1"
    anchor_turn_id: str
    anchor_turn_index: int = Field(ge=0)
    anchor_start: int = Field(ge=0)
    anchor_end: int = Field(gt=0)
    included_turn_ids: list[str]
    omitted_prior_turn_count: int = Field(default=0, ge=0)
    prefix_char_count: int = Field(gt=0)
    excluded_suffix_char_count: int = Field(ge=0)
    excluded_future_turn_count: int = Field(ge=0)
    content_sha256: str = Field(min_length=64, max_length=64)
    model: str
    thinking_level: str = "LOW"
    prompt_version: str


class ConflictError(ValueError):
    pass


def position(conversation: Conversation, anchor: Anchor) -> tuple[Turn, str, str]:
    index = next((i for i, turn in enumerate(conversation.turns) if turn.id == anchor.turn_id), -1)
    if index < 0:
        raise ValueError("Unknown turn")
    turn = conversation.turns[index]
    if not 0 <= anchor.start < anchor.end <= len(turn.text):
        raise ValueError("Invalid selection offsets")
    # Offsets are Unicode code points, not JavaScript UTF-16 code units.
    context = "\n".join(f"{item.speaker}: {item.text}" for item in conversation.turns[:index])
    return turn, context, turn.text[: anchor.end]


def build_prefix_payload_and_snapshot(
    conversation: Conversation,
    anchor: Anchor,
    *,
    model: str,
    prompt_version: str,
    thinking_level: str = "LOW",
    max_prior_chars: int = 96000,
) -> tuple[str, ContextSnapshot]:
    index = next((i for i, turn in enumerate(conversation.turns) if turn.id == anchor.turn_id), -1)
    if index < 0:
        raise ValueError("Unknown turn")
    turn = conversation.turns[index]
    if not 0 <= anchor.start < anchor.end <= len(turn.text):
        raise ValueError("Invalid selection offsets")

    prefix = turn.text[: anchor.end]
    prior_all = conversation.turns[:index]
    selected_prior: list[Turn] = []
    used_chars = 0
    for item in reversed(prior_all):
        line_cost = len(item.speaker) + len(item.text) + 4
        if selected_prior and used_chars + line_cost > max_prior_chars:
            break
        selected_prior.append(item)
        used_chars += line_cost
    selected_prior.reverse()

    omitted_count = len(prior_all) - len(selected_prior)
    prior_dialogue = "\n".join(f"{item.speaker}: {item.text}" for item in selected_prior)
    payload_dict = {
        "meeting_date": conversation.meeting_date,
        "prior_turns": [
            {"turn_id": item.id, "speaker": item.speaker, "text": item.text}
            for item in selected_prior
        ],
        "prior_dialogue": prior_dialogue,
        "current_turn_id": turn.id,
        "current_speaker": turn.speaker,
        "current_prefix": prefix,
    }
    prompt = json.dumps(payload_dict, ensure_ascii=False)
    content_sha256 = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
    snapshot = ContextSnapshot(
        conversation_id=conversation.id,
        source=conversation.source,
        source_id=conversation.source_id,
        source_revision=conversation.source_revision,
        derivation_version=conversation.derivation_version,
        anchor_turn_id=turn.id,
        anchor_turn_index=index,
        anchor_start=anchor.start,
        anchor_end=anchor.end,
        included_turn_ids=[item.id for item in selected_prior],
        omitted_prior_turn_count=omitted_count,
        prefix_char_count=len(prefix),
        excluded_suffix_char_count=len(turn.text) - anchor.end,
        excluded_future_turn_count=len(conversation.turns) - index - 1,
        content_sha256=content_sha256,
        model=model,
        thinking_level=thinking_level,
        prompt_version=prompt_version,
    )
    return prompt, snapshot


def audit_anchor_ai_suggestion(
    conversation: Conversation,
    anchor: Anchor,
    suggestion: AISuggestion,
    snapshot: ContextSnapshot,
    *,
    min_call_confidence: float = 0.75,
    min_effort_confidence: float = 0.70,
) -> tuple[dict, list[str]]:
    """Build structured ai_meta and review_reasons for the 'Cần xem kỹ' queue."""
    visible_by_turn: dict[str, str] = {}
    included_set = set(snapshot.included_turn_ids)
    for t in conversation.turns:
        if t.id in included_set:
            visible_by_turn[t.id] = t.text
        elif t.id == anchor.turn_id:
            visible_by_turn[t.id] = t.text[: anchor.end]

    contradictions: list[str] = []
    for ref in suggestion.evidence_refs:
        allowed_text = visible_by_turn.get(ref.turn_id)
        if allowed_text is None:
            contradictions.append("evidence_turn_outside_prefix_context")
        elif ref.quote.strip() not in allowed_text:
            contradictions.append("evidence_quote_not_verbatim_in_prefix")

    if (
        suggestion.label == "non"
        and suggestion.effort_confidence is not None
        and suggestion.effort_confidence > 0.25
    ):
        contradictions.append("non_label_with_effort_confidence")
    if (
        suggestion.label in {"fast", "deep"}
        and suggestion.call_confidence is not None
        and suggestion.effort_confidence is None
    ):
        contradictions.append("call_positive_missing_effort_confidence")

    review_reasons: list[str] = []
    if suggestion.call_confidence is None:
        review_reasons.append("missing_call_confidence")
    elif suggestion.call_confidence < min_call_confidence:
        review_reasons.append("low_call_confidence")
    if suggestion.label in {"fast", "deep"} and suggestion.effort_confidence is None:
        review_reasons.append("missing_effort_confidence")
    if (
        suggestion.label in {"fast", "deep"}
        and suggestion.effort_confidence is not None
        and suggestion.effort_confidence < min_effort_confidence
    ):
        review_reasons.append("low_effort_confidence")
    if (
        suggestion.context_sufficiency != "sufficient"
        or snapshot.omitted_prior_turn_count > 0
    ):
        review_reasons.append("insufficient_or_truncated_context")

    visible_turns = [
        t for t in conversation.turns if t.id in visible_by_turn
    ]
    if any(t.speaker_status in {"unknown", "diarized_unverified"} for t in visible_turns):
        review_reasons.append("unverified_speaker")
    if contradictions:
        review_reasons.append("ai_contradiction")

    ai_meta = {
        "self_assessed": True,
        "calibrated": False,
        "call_confidence": suggestion.call_confidence,
        "effort_confidence": (
            None if suggestion.label == "non" and not contradictions else suggestion.effort_confidence
        ),
        "uncertainty_reason": suggestion.uncertainty_reason,
        "context_sufficiency": suggestion.context_sufficiency,
        "evidence_refs": [ref.model_dump() for ref in suggestion.evidence_refs],
        "contradiction_flags": sorted(set(contradictions)),
    }
    return ai_meta, sorted(set(review_reasons))
