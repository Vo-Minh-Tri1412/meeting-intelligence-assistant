"""Stage local live-window suggestions as pending labels in Context Studio."""

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import get_args

from meeting_intelligence.ml.config import load_config
from meeting_intelligence.ml.data import file_sha256, read_samples
from meeting_intelligence.ml.vi_real_holdout import BATCH as VI_TEST_BATCH
from meeting_intelligence.ml.vi_real_holdout import verify_real_test
from meeting_labeler.models import (
    WINDOW_SOURCE,
    WINDOW_TURN,
    Anchor,
    Conversation,
    Label,
    Split,
    Turn,
)
from meeting_labeler.store import Store

ROOT = Path(__file__).resolve().parents[1]


def import_drafts(store: Store, candidates: Path, drafts: Path, config_path: Path, split: Split = "test") -> dict:
    rows = {row.source_id: row for row in read_samples(candidates) if row.split == split}
    batch = json.loads(drafts.read_text(encoding="utf-8-sig"))
    revision = file_sha256(candidates)
    if batch["candidate_sha256"] != revision or not batch["batch_id"].strip():
        raise ValueError("The draft batch does not match the candidate snapshot")
    if batch.get("split", "test") != split:
        raise ValueError("The draft batch does not match the requested split")
    config = load_config(config_path)
    if config.input_policy != "live-window-v1":
        raise ValueError("The review batch requires the live-window configuration")
    profile = [config.fast_model, config.deep_model, config.prompt_version]
    ids, fingerprints = set(), set()
    staged = []
    classes = Counter()
    for draft in batch["items"]:
        row = rows[draft["source_id"]]
        label, reason = draft["label"], draft["reason"].strip()
        if label not in get_args(Label) or not reason or len(reason) > 4000:
            raise ValueError(f"Invalid suggested label or reason: {row.source_id}")
        if row.reviewed or row.annotation.get("input_policy") != config.input_policy:
            raise ValueError(f"Expected an unreviewed live-window candidate: {row.source_id}")
        if row.sample_id in ids or row.fingerprint in fingerprints:
            raise ValueError(f"Duplicate window in draft selection: {row.source_id}")
        ids.add(row.sample_id)
        fingerprints.add(row.fingerprint)
        classes[label] += 1
        source_information = batch.get("groups", {}).get(row.group_id, {})
        source_window = batch.get("windows", {}).get(row.source_id, {})
        group = source_information.get("title") or row.group_id.rsplit(":", 1)[-1]
        number = row.source_id.rsplit(":w", 1)[-1]
        parts = [("prior-context", "Ngữ cảnh trước", row.context),
                 ("draft-context", "Đề xuất đang mở", row.draft_context),
                 (WINDOW_TURN, "Transcript mới", row.text)]
        turns = [Turn(id=key, speaker=heading, text=value, speaker_status="unknown")
                 for key, heading, value in parts if value]
        conversation = Conversation(
            id=f"{WINDOW_SOURCE}:{row.sample_id}", source=WINDOW_SOURCE, source_id=row.source_id,
            source_revision=revision, title=f"{group} · Cửa sổ {number}", language="vi",
            split=row.split, group_id=row.group_id, derivation_version=config.input_policy, turns=turns,
            curation_meta={"router_window": {"source": row.source, "sample_id": row.sample_id,
                                           "effort_profile": profile, "batch": batch["batch_id"],
                                           **({"source_url": source_window.get("url", source_information["url"]),
                                              "source_kind": source_information["kind"]}
                                              if source_information else {})}},
        )
        evidence = []
        for text in draft.get("evidence", []):
            turn = next((turn for turn in turns if text and text in turn.text), None)
            if turn is None:
                raise ValueError(f"Evidence missing from the observed window: {row.source_id}")
            evidence.append({"turn_id": turn.id, "quote": text})
        anchor = Anchor(turn_id=WINDOW_TURN, start=0, end=len(row.text))
        metadata = {"evidence_refs": evidence, "uncertainty_reason": draft.get("uncertainty", "")}
        staged.append((conversation, anchor, label, reason, metadata))

    groups = len({item[0].group_id for item in staged})
    if not staged:
        raise ValueError("The draft batch is empty")
    if split == "test" and batch["batch_id"] == VI_TEST_BATCH:
        verify_real_test(ROOT, [rows[draft["source_id"]] for draft in batch["items"]])
    elif split == "test" and (
        len(staged) < 60 or groups < 12 or any(classes[label] < 15 for label in get_args(Label))
    ):
        raise ValueError("The draft batch does not meet the Phase 2 window coverage requirements")

    imported = 0
    for conversation, anchor, label, reason, metadata in staged:
        store.import_conversation(conversation)
        if store.annotations(conversation.id):
            continue
        store.save(conversation.id, anchor, label, origin="ai", actor="Codex", reason=reason,
                   model="Codex", prompt_version=batch["batch_id"], ai_meta=metadata,
                   review_reasons=["phase2_window_pending_human_review"])
        imported += 1
    return {"split": split, "windows": len(staged), "groups": groups,
            "suggestions": dict(classes), "imported": imported}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--drafts", required=True, type=Path)
    parser.add_argument("--candidates", type=Path, default=ROOT /
                        "data/annotations/intelligence/router_review_drafts/window_v1_candidates.jsonl")
    parser.add_argument("--database", type=Path, default=ROOT / "runtime/labeler/annotations.sqlite3")
    parser.add_argument("--split", choices=get_args(Split), default="test")
    args = parser.parse_args()
    print(json.dumps(import_drafts(Store(args.database), args.candidates, args.drafts,
                                   ROOT / "configs/router_live_window.toml", args.split)))


if __name__ == "__main__":
    main()
