"""Normalize complete conversations, retaining source groups and original turn order."""

import hashlib
import json
import re
import tomllib
from pathlib import Path

from meeting_intelligence.ml.data import file_sha256
from meeting_intelligence.ml.source_policy import local_policy
from meeting_labeler.models import Conversation, Turn
from meeting_labeler.store import Store


def stable_split(group: str):
    bucket = int(hashlib.sha256(group.encode()).hexdigest()[:8], 16) % 100
    return "train" if bucket < 70 else "validation" if bucket < 85 else "test"


def transcript_turns(text: str) -> list[Turn]:
    result = []
    for line in text.splitlines():
        line = line.strip()
        if not line or re.match(r"^(#{1,6}\s|[-=]{3,}$|```)", line):
            continue
        # Includes ordinary Name: text and Markdown **Name (AB):** text.
        match = re.match(r"^(?:\[([^\]]+)\]\s*)?\*{0,2}([^:]{1,120}):\*{0,2}\s*(.*)$", line)
        if match and match.group(3).strip():
            result.append(Turn(id=f"t{len(result):05d}", timestamp=match.group(1) or "",
                               speaker=match.group(2).strip("* "), text=match.group(3).strip()))
        elif result:
            result[-1].text += "\n" + line
        else:
            # Preserve a preamble as a turn instead of silently discarding source text.
            result.append(Turn(id="t00000", speaker="Transcript", text=line))
    if len(result) < 2:
        raise ValueError("Transcript could not be parsed into at least two turns")
    return result


def make_conversation(source, source_id, revision, title, language, turns, split=None,
                      group=None, date=""):
    group = group or f"{source}:{source_id}"
    identifier = hashlib.sha256(f"{source}:{revision}:{source_id}".encode()).hexdigest()[:24]
    return Conversation(id=identifier, source=source, source_id=source_id, source_revision=revision,
                        group_id=group, title=title, language=language, turns=turns,
                        split=split or stable_split(group), meeting_date=date)


def conversations(name: str, entry: dict, root: Path):
    raw = root / entry["target"]
    revision = entry.get("revision", entry.get("version", "local"))
    if name == "synthetic_meeting_to_task":
        for path in sorted((raw / "data").glob("*/metadata.json")):
            metadata = json.loads(path.read_text(encoding="utf-8"))
            text = (path.parent / "transcript.txt").read_text(encoding="utf-8-sig")
            yield make_conversation(name, metadata["case_id"], revision, metadata["meeting_title"],
                                    "vi/en", transcript_turns(text), date=metadata.get("meeting_date", ""))
    elif name == "qmsum":
        for native, split in (("train", "train"), ("val", "validation"), ("test", "test")):
            file = raw / "data/ALL/jsonl" / f"{native}.jsonl"
            for index, line in enumerate(file.read_text(encoding="utf-8").splitlines()):
                item = json.loads(line)
                turns = [Turn(id=f"t{i:05d}", speaker=turn["speaker"], text=turn["content"])
                         for i, turn in enumerate(item["meeting_transcripts"]) if turn["content"].strip()]
                title = next((topic["topic"] for topic in item.get("topic_list", []) if topic.get("topic")),
                             f"Meeting {index + 1}")
                yield make_conversation(name, f"{native}:{index}", revision, title, "en", turns, split)
    elif name == "seadialogues":
        import pyarrow.parquet as parquet

        fields = ("generated_convo_gpt4omini", "generated_convo_gemini15flash",
                  "generated_convo_aya", "generated_convo_llama31")
        for file in sorted((raw / "data").glob("*.parquet")):
            for index, item in enumerate(parquet.read_table(file).to_pylist()):
                if item["lang"] != "vie":
                    continue
                group = f"seadialogues:{file.name}:{index}"
                for field in fields:
                    transcript = item.get(field, "")
                    if not transcript.strip():
                        raise ValueError(f"Missing Vietnamese variant {index}/{field}")
                    title = f"{item.get('topic_1', 'Hội thoại')} · {field.removeprefix('generated_convo_')}"
                    yield make_conversation(name, f"{index}:{field}", revision, title,
                                            "vi", transcript_turns(transcript), group=group)
    else:
        raise ValueError(f"Unsupported conversation source: {name}")


def import_registry(store: Store, root: Path) -> dict:
    registry = tomllib.loads((root / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    policy = local_policy(root)
    counts = {}
    for name in policy.get("sources", {}):
        entry = registry[name]
        override = policy.get("local_research", {}).get(name, {})
        if not entry.get("training_allowed") and not (
            override.get("enabled") and override.get("annotation_allowed")
        ):
            continue
        receipt_path = root / entry["target"] / "receipt.json"
        if not receipt_path.exists():
            counts[name] = {"status": "not_downloaded"}
            continue
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        if receipt["source"] != entry:
            raise ValueError(f"Registry changed for {name}")
        for relative, expected in receipt["sha256"].items():
            if file_sha256(root / entry["target"] / relative) != expected:
                raise ValueError(f"Source integrity failed: {name}")
        imported = total = 0
        for conversation in conversations(name, entry, root):
            total += 1
            imported += store.import_conversation(conversation)
        counts[name] = {"total": total, "new": imported}
    return counts
