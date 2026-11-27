"""Bound pending card context and validate live corrections against the sent evidence."""

import json
from collections import Counter

from pydantic import ValidationError

from meeting_contracts.models.transcript import TranscriptSegment
from meeting_intelligence.tools.definitions.proposals import LlmDraftUpdate

PENDING_CARDS_BUDGET = 2_000


def context_bytes(value: object) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def trim_pending_cards(cards: list[dict]) -> None:
    for card in reversed(cards):
        if "excerpt" in card:
            del card["excerpt"]
            return
    cards.pop()


def validate_draft_updates(
    raw: object, cards: list[dict], transcripts: list[TranscriptSegment],
) -> tuple[list[dict], int]:
    if not isinstance(raw, list):
        return [], int(raw is not None)
    candidate_ids = {card["card_id"] for card in cards}
    references = Counter(
        item["card_id"] for item in raw
        if isinstance(item, dict) and isinstance(item.get("card_id"), str)
    )
    evidence = {segment.segment_id: segment for segment in transcripts if segment.is_final}
    updates = []
    for item in raw[:3]:
        try:
            update = LlmDraftUpdate.model_validate(item)
        except ValidationError:
            continue
        if update.card_id not in candidate_ids or references[update.card_id] != 1:
            continue
        if not update.changes.model_fields_set:
            continue
        for ref in update.source_refs:
            segment = evidence.get(ref.segment_id)
            if (
                segment is None or "revision" not in ref.model_fields_set or ref.revision != segment.revision
                or (ref.quote and ref.quote.strip() not in segment.text)
            ):
                break
        else:
            updates.append(update.model_dump(exclude_unset=True))
    return updates, len(raw) - len(updates)
