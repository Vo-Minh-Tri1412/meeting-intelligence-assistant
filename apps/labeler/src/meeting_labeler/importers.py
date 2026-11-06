"""Normalize complete conversations, enforcing mandatory accepted-manifest verification."""

import hashlib
import json
import re
import tomllib
from pathlib import Path

from meeting_intelligence.ml.data import file_sha256
from meeting_intelligence.ml.source_policy import local_policy
from meeting_labeler.curation.schema import CuratedConversation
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
            result.append(
                Turn(
                    id=f"t{len(result):05d}",
                    timestamp=match.group(1) or "",
                    speaker=match.group(2).strip("* "),
                    text=match.group(3).strip(),
                )
            )
        elif result:
            result[-1].text += "\n" + line
        else:
            # Preserve a preamble as a turn instead of silently discarding source text.
            result.append(Turn(id="t00000", speaker="Transcript", text=line, speaker_status="unknown"))
    if len(result) < 2:
        raise ValueError("Transcript could not be parsed into at least two turns")
    return result


def make_conversation(
    source,
    source_id,
    revision,
    title,
    language,
    turns,
    split=None,
    group=None,
    date="",
):
    group = group or f"{source}:{source_id}"
    identifier = hashlib.sha256(f"{source}:{revision}:{source_id}".encode()).hexdigest()[:24]
    return Conversation(
        id=identifier,
        source=source,
        source_id=source_id,
        source_revision=revision,
        group_id=group,
        canonical_family_id=group,
        title=title,
        language=language,
        turns=turns,
        split=split or stable_split(group),
        meeting_date=date,
    )


def load_verified_curated_conversations(
    name: str,
    manifest_relpath: str,
    raw_receipt_path: Path,
    root: Path,
):
    manifest_path = (root / manifest_relpath).resolve()
    if not manifest_path.is_relative_to((root / "data/processed/intelligence").resolve()):
        raise ValueError(f"Curated manifest must reside under data/processed/intelligence: {name}")
    if not manifest_path.exists():
        raise FileNotFoundError(f"Curated accepted manifest missing for {name}: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("gate_passed") is not True or manifest.get("source") != name:
        raise ValueError(f"Curated manifest failed gate check for {name}")
    if manifest.get("raw_receipt_sha256") != file_sha256(raw_receipt_path):
        raise ValueError(f"Curated manifest raw receipt hash mismatch for {name}")

    accepted_dir = manifest_path.parent
    files = manifest.get("files", {})
    if set(files) != {"conversations.jsonl", "source_map.jsonl"}:
        raise ValueError(f"Curated manifest missing required files for {name}")
    for fname, expected_sha in files.items():
        fpath = accepted_dir / fname
        if not fpath.exists() or file_sha256(fpath) != expected_sha:
            raise ValueError(f"Curated payload integrity check failed: {name}/{fname}")

    manifest_sha = file_sha256(manifest_path)
    source_map_sha = files["source_map.jsonl"]
    conv_path = accepted_dir / "conversations.jsonl"
    for line_no, line in enumerate(conv_path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        curated = CuratedConversation.model_validate_json(line)
        if curated.source != name:
            raise ValueError(f"Mismatched source in {conv_path.name}:{line_no}")
        turns = [
            Turn(
                id=t.id,
                speaker=t.speaker,
                speaker_status=t.speaker_status,
                text=t.text,
                timestamp=t.timestamp,
                parent_turn_id=t.parent_turn_id,
            )
            for t in curated.turns
        ]
        yield Conversation(
            id=curated.id,
            source=curated.source,
            source_id=curated.source_id,
            source_revision=curated.source_revision,
            derivation_version=curated.derivation_version,
            group_id=curated.group_id,
            canonical_family_id=curated.canonical_family_id,
            curation_stratum=curated.curation_stratum,
            curation_meta={
                "judge_verdict": (
                    curated.judge_verdict.model_dump() if curated.judge_verdict else None
                ),
                "judge_model": curated.judge_model,
                "judge_prompt_version": curated.judge_prompt_version,
                "accepted_manifest_sha256": manifest_sha,
                "source_map_sha256": source_map_sha,
                "normalizer_version": manifest.get("normalizer_version", ""),
            },
            review_flags=curated.review_flags,
            title=curated.title,
            language=curated.language,
            split=curated.split,
            meeting_date=curated.meeting_date,
            turns=turns,
        )


def conversations(name: str, entry: dict, root: Path, source_cfg: dict | None = None):
    cfg = source_cfg or {}
    if cfg.get("format") == "curated_accepted" or "accepted_manifest" in cfg:
        manifest_rel = cfg.get("accepted_manifest")
        if not manifest_rel:
            raise ValueError(f"curated_accepted source {name} requires accepted_manifest path")
        yield from load_verified_curated_conversations(
            name, manifest_rel, root / entry["target"] / "receipt.json", root
        )
        return

    raw = root / entry["target"]
    revision = entry.get("revision", entry.get("version", "local"))
    if name == "synthetic_meeting_to_task":
        for path in sorted((raw / "data").glob("*/metadata.json")):
            metadata = json.loads(path.read_text(encoding="utf-8"))
            text = (path.parent / "transcript.txt").read_text(encoding="utf-8-sig")
            yield make_conversation(
                name,
                metadata["case_id"],
                revision,
                metadata["meeting_title"],
                "vi/en",
                transcript_turns(text),
                date=metadata.get("meeting_date", ""),
            )
    elif name == "qmsum":
        for native, split in (("train", "train"), ("val", "validation"), ("test", "test")):
            file = raw / "data/ALL/jsonl" / f"{native}.jsonl"
            for index, line in enumerate(file.read_text(encoding="utf-8").splitlines()):
                item = json.loads(line)
                turns = [
                    Turn(id=f"t{i:05d}", speaker=turn["speaker"], text=turn["content"])
                    for i, turn in enumerate(item["meeting_transcripts"])
                    if turn["content"].strip()
                ]
                title = next(
                    (topic["topic"] for topic in item.get("topic_list", []) if topic.get("topic")),
                    f"Meeting {index + 1}",
                )
                yield make_conversation(
                    name, f"{native}:{index}", revision, title, "en", turns, split
                )
    elif name == "seadialogues":
        import pyarrow.parquet as parquet

        fields = (
            "generated_convo_gpt4omini",
            "generated_convo_gemini15flash",
            "generated_convo_aya",
            "generated_convo_llama31",
        )
        for file in sorted((raw / "data").glob("*.parquet")):
            for index, item in enumerate(parquet.read_table(file).to_pylist()):
                if item["lang"] != "vie":
                    continue
                group = f"seadialogues:{file.name}:{index}"
                for field in fields:
                    transcript = item.get(field, "")
                    if not transcript.strip():
                        raise ValueError(f"Missing Vietnamese variant {index}/{field}")
                    short = field.removeprefix("generated_convo_")
                    title = f"{item.get('topic_1', 'Hội thoại')} · {short}"
                    yield make_conversation(
                        name,
                        f"{index}:{field}",
                        revision,
                        title,
                        "vi",
                        transcript_turns(transcript),
                        group=group,
                    )
    else:
        raise ValueError(f"Unsupported conversation source: {name}")


def import_registry(store: Store, root: Path) -> dict:
    registry = tomllib.loads((root / "configs/datasets.toml").read_text(encoding="utf-8"))[
        "datasets"
    ]
    policy = local_policy(root)
    sources_cfg = policy.get("sources", {})
    counts = {}
    for name, src_cfg in sources_cfg.items():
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

        if src_cfg.get("format") == "curated_accepted" or "accepted_manifest" in src_cfg:
            manifest_path = root / src_cfg["accepted_manifest"]
            if not manifest_path.exists():
                counts[name] = {"status": "not_curated_yet"}
                continue

        imported = total = 0
        for conversation in conversations(name, entry, root, src_cfg):
            total += 1
            imported += store.import_conversation(conversation)
        counts[name] = {"total": total, "new": imported}
    return counts
