"""Immutable local DVC snapshot preserving provenance, AI/Human history, and prefix router rows."""

import json
import subprocess
import sys
import tomllib
import uuid
from datetime import UTC, datetime
from pathlib import Path

import yaml

from meeting_intelligence.ml.data import RouterSample, file_sha256
from meeting_intelligence.ml.source_policy import approved_training_sources
from meeting_intelligence.ml.vi_real_holdout import EXCLUDED_BATCH, REVIEW_BATCHES, verify_real_test
from meeting_intelligence.ml.vi_real_holdout import SOURCE as REAL_VI_SOURCE
from meeting_labeler.models import WINDOW_SOURCE, WINDOW_TURN, Anchor, Conversation, Split, position
from meeting_labeler.store import Store


def router_records(conversations: dict, labels: list[dict], human_only: bool = True):
    result = []
    for label in labels:
        if label["label"] is None or (human_only and label["origin"] != "human"):
            continue
        conversation = Conversation.model_validate(conversations[label["conversation_id"]])
        if conversation.source == WINDOW_SOURCE:
            continue
        anchor = Anchor(turn_id=label["turn_id"], start=label["start"], end=label["end"])
        turn, context, prefix = position(conversation, anchor)
        call = int(label["label"] != "non")
        group = (
            conversation.canonical_family_id
            or conversation.group_id
            or conversation.id
        )
        provenance = {
            "origin": label["origin"],
            "actor": label["actor"],
            "model": label["model"] if label["origin"] == "ai" else "",
            "prompt_version": label["prompt_version"] if label["origin"] == "ai" else "",
            "revision": label["revision"],
            "start": anchor.start,
            "end": anchor.end,
            "context_policy": "prefix-through-anchor-v1",
            "source_revision": conversation.source_revision,
            "derivation_version": conversation.derivation_version,
            "canonical_family_id": group,
            "speaker_status": turn.speaker_status,
            "reviewed_from_event_id": label.get("reviewed_from_event_id"),
            "source_map_sha256": conversation.curation_meta.get("source_map_sha256"),
            "accepted_manifest_sha256": conversation.curation_meta.get("accepted_manifest_sha256"),
        }
        # Only attach AI confidence/snapshot when the exported record itself has origin == "ai";
        # human-reviewed labels never inherit AI confidence scores.
        if label["origin"] == "ai":
            provenance["ai_meta"] = label.get("ai_meta")
            if isinstance(label.get("context_snapshot"), dict):
                provenance["context_snapshot_sha256"] = label["context_snapshot"].get(
                    "content_sha256"
                )

        result.append(
            RouterSample(
                sample_id=f"studio:{label['id']}",
                source=conversation.source,
                source_id=f"{conversation.source_id}:{turn.id}:{label['end']}",
                group_id=group,
                split=conversation.split,
                text=prefix,
                context=context,
                call_llm=call,
                needs_deep=int(label["label"] == "deep") if call else None,
                reviewed=label["origin"] == "human",
                reviewer=label["actor"] if label["origin"] == "human" else "",
                label_reason=(
                    label["reason"]
                    or f"Human selected {label['label']} at {turn.id}:{anchor.end}"
                ),
                annotation=provenance,
            )
        )
    return result


def reviewed_windows(store: Store, root: Path, split: Split | None = None, batch: str = "") -> list[RouterSample]:
    conversations, labels, _ = store.snapshot()
    registry = tomllib.loads((root / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    allowed_sources = approved_training_sources(root, registry)
    records = []
    batches = set()
    real_batches = {}
    for label in labels:
        conversation = conversations[label["conversation_id"]]
        if conversation["source"] != WINDOW_SOURCE or label["origin"] != "human" or not label["label"]:
            continue
        if split is not None and conversation["split"] != split:
            continue
        window = conversation["curation_meta"]["router_window"]
        if window.get("batch") == EXCLUDED_BATCH:
            continue
        if batch and window.get("batch") != batch:
            continue
        batches.add(window.get("batch"))
        is_real_vi_test = (conversation["split"] == "test" and window["source"] == REAL_VI_SOURCE
                           and window.get("batch") in REVIEW_BATCHES)
        if window["source"] not in allowed_sources and not is_real_vi_test:
            raise ValueError("Có nguồn cửa sổ chưa được cho phép xuất nhãn local.")
        turns = {turn["id"]: turn["text"] for turn in conversation["turns"]}
        call = int(label["label"] != "non")
        record = RouterSample(
            sample_id=window["sample_id"], source=window["source"],
            source_id=conversation["source_id"], group_id=conversation["group_id"],
            split=conversation["split"], text=turns[WINDOW_TURN],
            context=turns.get("prior-context", ""), draft_context=turns.get("draft-context", ""),
            call_llm=call, needs_deep=int(label["label"] == "deep") if call else None,
            reviewed=True, reviewer=label["actor"],
            label_reason=label["reason"] or f"Người duyệt chọn {label['label']} cho toàn bộ cửa sổ.",
            annotation={"origin": "human", "input_policy": conversation["derivation_version"],
                        "effort_profile": window["effort_profile"], "revision": label["revision"],
                        "reviewed_from_event_id": label.get("reviewed_from_event_id")},
        )
        records.append(record)
        if is_real_vi_test:
            real_batches.setdefault(window["batch"], []).append(record)
    if split == "test" and not batch and len(batches) > 1:
        raise ValueError("Chọn một đợt duyệt test trước khi xuất.")
    for batch_id, real_records in real_batches.items():
        verify_real_test(root, real_records, batch_id=batch_id)
    return sorted(records, key=lambda row: (row.group_id, row.source_id))


def export_snapshot(store: Store, root: Path, human_only: bool = True, register_dvc: bool = True):
    conversations, labels, events = store.snapshot()
    if not any(row["label"] is not None for row in labels):
        raise ValueError("Chưa có nhãn để xuất.")
    records = router_records(conversations, labels, human_only)
    registry_path = root / "configs/datasets.toml"
    registry = tomllib.loads(registry_path.read_text(encoding="utf-8"))["datasets"]
    if any(row.source not in approved_training_sources(root, registry) for row in records):
        raise ValueError("Có nguồn chưa được cho phép xuất nhãn train local.")
    identifier = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:6]
    out = root / "data/annotations/intelligence/studio_exports" / identifier
    out.mkdir(parents=True, exist_ok=False)

    def write(name: str, rows):
        (out / name).write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
            encoding="utf-8",
        )

    write("conversations.jsonl", conversations.values())
    write("annotations.jsonl", labels)
    write("history.jsonl", events)
    write("router.jsonl", [row.model_dump() for row in records])
    manifest = {
        "schema_version": "1.0",
        "context_policy": "prefix-through-anchor-v1",
        "human_only_router_export": human_only,
        "router_records": len(records),
        "human_current": sum(row["origin"] == "human" and row["label"] is not None for row in labels),
        "ai_current": sum(row["origin"] == "ai" and row["label"] is not None for row in labels),
        "history_events": len(events),
        "registry_sha256": file_sha256(registry_path),
        "annotation_policy_sha256": file_sha256(root / "configs/annotation.toml"),
        "push_allowed": False,
        "files": {p.name: file_sha256(p) for p in sorted(out.iterdir())},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    pointer = out.with_suffix(".dvc")
    if register_dvc:
        process = subprocess.run(
            [sys.executable, "-m", "dvc", "add", "--quiet", out.relative_to(root).as_posix()],
            cwd=root,
            capture_output=True,
        )
        if process.returncode:
            raise ValueError(
                f"Snapshot đã lưu tại {out}; chưa đăng ký DVC. "
                "Chạy labeler với --group data rồi dvc add thư mục này."
            )
        data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
        data["outs"][0]["push"] = False
        pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return {
        "id": identifier,
        "path": str(out),
        "dvc_pointer": str(pointer) if register_dvc else None,
        "router_records": len(records),
        "human": manifest["human_current"],
        "ai": manifest["ai_current"],
    }
