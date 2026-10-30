"""Immutable local DVC snapshot with provenance and prefix-only router records."""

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
from meeting_labeler.models import Anchor, Conversation, position
from meeting_labeler.store import Store


def router_records(conversations: dict, labels: list[dict], human_only=True):
    result = []
    for label in labels:
        if label["label"] is None or (human_only and label["origin"] != "human"):
            continue
        conversation = Conversation.model_validate(conversations[label["conversation_id"]])
        anchor = Anchor(turn_id=label["turn_id"], start=label["start"], end=label["end"])
        turn, context, prefix = position(conversation, anchor)
        call = int(label["label"] != "non")
        result.append(RouterSample(
            sample_id=f"studio:{label['id']}", source=conversation.source,
            source_id=f"{conversation.source_id}:{turn.id}:{label['end']}",
            group_id=conversation.group_id or conversation.id, split=conversation.split,
            text=prefix, context=context, call_llm=call,
            needs_deep=int(label["label"] == "deep") if call else None,
            reviewed=label["origin"] == "human",
            reviewer=label["actor"] if label["origin"] == "human" else "",
            label_reason=label["reason"] or f"Human selected {label['label']} at {turn.id}:{anchor.end}",
            annotation={"origin": label["origin"], "actor": label["actor"],
                        "model": label["model"], "prompt_version": label["prompt_version"],
                        "revision": label["revision"], "start": anchor.start, "end": anchor.end,
                        "context_policy": "prefix-through-anchor-v1",
                        "source_revision": conversation.source_revision},
        ))
    return result


def export_snapshot(store: Store, root: Path, human_only=True, register_dvc=True):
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

    def write(name, rows):
        (out / name).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
                                encoding="utf-8")

    write("conversations.jsonl", conversations.values())
    write("annotations.jsonl", labels)
    write("history.jsonl", events)
    write("router.jsonl", [row.model_dump() for row in records])
    manifest = {
        "schema_version": "1.0", "context_policy": "prefix-through-anchor-v1",
        "human_only_router_export": human_only, "router_records": len(records),
        "human_current": sum(row["origin"] == "human" and row["label"] is not None for row in labels),
        "ai_current": sum(row["origin"] == "ai" and row["label"] is not None for row in labels),
        "registry_sha256": file_sha256(registry_path),
        "annotation_policy_sha256": file_sha256(root / "configs/annotation.toml"),
        "push_allowed": False,
        "files": {p.name: file_sha256(p) for p in sorted(out.iterdir())},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    pointer = out.with_suffix(".dvc")
    if register_dvc:
        process = subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet",
                                  out.relative_to(root).as_posix()], cwd=root, capture_output=True)
        if process.returncode:
            raise ValueError(f"Snapshot đã lưu tại {out}; chưa đăng ký DVC. Chạy labeler với --group data rồi dvc add thư mục này.")
        data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
        data["outs"][0]["push"] = False
        pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return {"id": identifier, "path": str(out), "dvc_pointer": str(pointer) if register_dvc else None,
            "router_records": len(records), "human": manifest["human_current"], "ai": manifest["ai_current"]}
