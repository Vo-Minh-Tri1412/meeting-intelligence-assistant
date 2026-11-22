"""Diagnostic classifiers for manual ASR crop evaluation and multi-speaker turn overlap."""
from __future__ import annotations

import re
import unicodedata

DOMAIN_TERMS = {
    "cam",
    "short",
    "fc",
    "donate",
    "content",
    "building",
    "source",
    "gaming",
    "tabi",
    "omo",
    "comfort",
    "unilever",
    "pg",
    "xhr",
    "upsell",
    "hiền",
    "lâm",
    "đồng",
    "tuấn",
    "huy",
    "hiếu",
}

HALLUCINATION_PHRASES = {
    "đăng ký kênh",
    "start",
    "hãy đăng ký kênh",
    "nhấn đăng ký kênh",
}

BACKCHANNEL_TOKENS = {"vâng", "dạ", "ừm", "ừ", "à", "ok", "vào"}


def tokenize(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFC", text or "").casefold()
    return re.findall(r"[^\W_]+", normalized, re.UNICODE)


def classify_evaluation_record(
    *,
    gt_text: str,
    pred_text: str,
    duration_s: float,
    manual_percentage: float | None = None,
) -> set[str]:
    tags: set[str] = set()
    raw_pred = (pred_text or "").strip()
    gt_tokens = set(tokenize(gt_text))
    pred_tokens = set(tokenize(raw_pred))
    missing = gt_tokens - pred_tokens

    if "<" in raw_pred:
        tags.add("s02_trailing_garbage_token")
    if duration_s < 1.2:
        tags.add("short_turn_under_1_2s")
    if raw_pred.casefold() in HALLUCINATION_PHRASES:
        tags.add("subtitle_hallucination")
    if missing & DOMAIN_TERMS:
        tags.add("proper_noun_or_domain_term")
    if (missing & BACKCHANNEL_TOKENS) and gt_tokens != pred_tokens:
        tags.add("backchannel_turn_substitution")
    if manual_percentage is not None and manual_percentage < 50.0:
        tags.add("severe_word_mismatch")
    return tags


def find_boundary_leakage(
    records: list[dict[str, str]],
    *,
    min_shared_tokens: int = 2,
) -> list[dict[str, object]]:
    leaks: list[dict[str, object]] = []
    for idx, rec in enumerate(records):
        gt_tokens = set(tokenize(rec["gt_text"]))
        pred_tokens = set(tokenize(rec["pred_text"]))
        missing_here = gt_tokens - pred_tokens
        if not missing_here:
            continue
        for neighbor_idx in (idx - 1, idx + 1):
            if 0 <= neighbor_idx < len(records):
                neighbor = records[neighbor_idx]
                neighbor_gt = set(tokenize(neighbor["gt_text"]))
                neighbor_pred = set(tokenize(neighbor["pred_text"]))
                extra_in_neighbor = neighbor_pred - neighbor_gt
                shared = sorted(missing_here & extra_in_neighbor)
                if len(shared) >= min_shared_tokens:
                    leaks.append(
                        {
                            "from_card_id": rec["card_id"],
                            "into_card_id": neighbor["card_id"],
                            "direction": "prev" if neighbor_idx < idx else "next",
                            "leaked_tokens": shared,
                        }
                    )
    return leaks


def detect_overlapping_turns(
    segments: list[dict[str, object]],
    *,
    tolerance_s: float = 0.01,
) -> list[dict[str, object]]:
    ordered = sorted(segments, key=lambda s: (float(s["start"]), float(s["end"]), str(s["id"])))
    overlaps: list[dict[str, object]] = []
    for i in range(len(ordered)):
        a = ordered[i]
        a_end = float(a["end"])
        for j in range(i + 1, len(ordered)):
            b = ordered[j]
            b_start = float(b["start"])
            if b_start >= a_end - tolerance_s:
                break
            overlap_s = min(a_end, float(b["end"])) - b_start
            overlaps.append(
                {
                    "first_id": a["id"],
                    "second_id": b["id"],
                    "first_speaker": a.get("speaker"),
                    "second_speaker": b.get("speaker"),
                    "cross_speaker": a.get("speaker") != b.get("speaker"),
                    "overlap_s": round(overlap_s, 3),
                }
            )
    return overlaps
