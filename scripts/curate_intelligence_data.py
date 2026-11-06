"""Run local cleaning, PII pre-flight, optional isolated Gemini Flash judge, and mandatory Gate."""

import argparse
import json
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

import yaml

from meeting_intelligence.ml.data import file_sha256
from meeting_labeler.curation.dedup import CrossSourceDeduplicator
from meeting_labeler.curation.gate import (
    RawConversationInput,
    RawTurnInput,
    curate_candidates,
    has_work_or_schedule_hint,
    stable_split,
    write_curated_outputs,
)
from meeting_labeler.curation.judge import GeminiSourceJudge, JudgeCache, RunBudgetGuard
from meeting_labeler.curation.pii import estimate_code_ratio, scan_outbound_pii_risk
from meeting_labeler.curation.schema import CurationConfig

ROOT = Path(__file__).resolve().parents[1]


def verify_raw_receipt(raw_dir: Path, expected_entry: dict) -> Path:
    receipt_path = raw_dir / "receipt.json"
    if not receipt_path.exists():
        raise ValueError(f"Missing raw receipt: {receipt_path}")
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    if receipt["source"] != expected_entry:
        raise ValueError(f"Registry changed since raw download for {raw_dir.name}")
    for rel, digest in receipt["sha256"].items():
        if file_sha256(raw_dir / rel) != digest:
            raise ValueError(f"Raw file SHA-256 mismatch: {raw_dir.name}/{rel}")
    return receipt_path


def _parse_Colon_turns(text: str, raw_source_id: str) -> list[RawTurnInput]:
    turns: list[RawTurnInput] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or re.match(r"^(#{1,6}\s|[-=]{3,}$|```)", stripped):
            continue
        match = re.match(r"^(?:\[([^\]]+)\]\s*)?\*{0,2}([^:]{1,120}):\*{0,2}\s*(.*)$", stripped)
        if match and match.group(3).strip():
            turns.append(
                RawTurnInput(
                    speaker=match.group(2).strip("* "),
                    text=match.group(3).strip(),
                    speaker_status="verified_source",
                    timestamp=match.group(1) or "",
                )
            )
        elif turns:
            turns[-1].text += "\n" + stripped
        else:
            turns.append(
                RawTurnInput(
                    speaker="Transcript",
                    text=stripped,
                    speaker_status="unknown",
                )
            )
    return turns


def iter_raw_candidates(name: str, entry: dict, root: Path):
    raw_dir = root / entry["target"]
    revision = entry.get("revision", entry.get("version", "local"))

    if name == "v5cd_multiturn_vi":
        rel = "vi_chatalpaca_cleaned.json"
        rows = json.loads((raw_dir / rel).read_text(encoding="utf-8"))
        role_map = {"human": "User", "user": "User", "gpt": "Assistant", "assistant": "Assistant"}
        for idx, item in enumerate(rows):
            conv_id = str(item.get("id", idx))
            raw_turns = item.get("conversations", [])
            turns = [
                RawTurnInput(
                    speaker=role_map.get(str(t.get("from", "")).lower(), str(t.get("from", "Speaker"))),
                    text=str(t.get("value", "")),
                    speaker_status="verified_source",
                )
                for t in raw_turns
            ]
            first_text = turns[0].text.splitlines()[0][:80] if turns and turns[0].text else conv_id
            yield RawConversationInput(
                source=name,
                source_id=conv_id,
                source_revision=revision,
                raw_relpath=rel,
                raw_record_key=f"[{idx}]",
                title=f"5CD #{conv_id} · {first_text}",
                language="vi",
                turns=turns,
                canonical_family_id=f"v5cd_multiturn_vi:{conv_id}",
                redact_handles=True,
            )
        return

    if name == "qmsum":
        for native, split in (("train", "train"), ("val", "validation"), ("test", "test")):
            rel = f"data/ALL/jsonl/{native}.jsonl"
            for idx, line in enumerate((raw_dir / rel).read_text(encoding="utf-8").splitlines()):
                item = json.loads(line)
                turns = [
                    RawTurnInput(
                        speaker=str(turn.get("speaker", "Speaker")),
                        text=str(turn.get("content", "")),
                        speaker_status="verified_source",
                    )
                    for turn in item.get("meeting_transcripts", [])
                    if str(turn.get("content", "")).strip()
                ]
                title = next(
                    (t["topic"] for t in item.get("topic_list", []) if t.get("topic")),
                    f"QMSum {native}:{idx}",
                )
                yield RawConversationInput(
                    source=name,
                    source_id=f"{native}:{idx}",
                    source_revision=revision,
                    raw_relpath=rel,
                    raw_record_key=f"line:{idx}",
                    title=title,
                    language="en",
                    turns=turns,
                    canonical_family_id=f"qmsum:{native}:{idx}",
                    native_split=split,  # type: ignore[arg-type]
                )
        return

    if name == "seadialogues":
        import pyarrow.parquet as parquet

        fields = (
            "generated_convo_gpt4omini",
            "generated_convo_gemini15flash",
            "generated_convo_aya",
            "generated_convo_llama31",
        )
        for pfile in sorted((raw_dir / "data").glob("*.parquet")):
            rel = pfile.relative_to(raw_dir).as_posix()
            for idx, item in enumerate(parquet.read_table(pfile).to_pylist()):
                if item.get("lang") != "vie":
                    continue
                family = f"seadialogues:{pfile.name}:{idx}"
                for field_name in fields:
                    transcript = str(item.get(field_name, ""))
                    short_model = field_name.removeprefix("generated_convo_")
                    title = f"{item.get('topic_1', 'Hội thoại')} · {short_model}"
                    yield RawConversationInput(
                        source=name,
                        source_id=f"{idx}:{short_model}",
                        source_revision=revision,
                        raw_relpath=rel,
                        raw_record_key=f"row:{idx}:{field_name}",
                        title=title,
                        language="vi",
                        turns=_parse_Colon_turns(transcript, f"{idx}:{short_model}"),
                        canonical_family_id=family,
                    )
        return

    if name == "synthetic_meeting_to_task":
        for meta_path in sorted((raw_dir / "data").glob("*/metadata.json")):
            metadata = json.loads(meta_path.read_text(encoding="utf-8"))
            t_path = meta_path.parent / "transcript.txt"
            rel = t_path.relative_to(raw_dir).as_posix()
            text = t_path.read_text(encoding="utf-8-sig")
            case_id = str(metadata["case_id"])
            yield RawConversationInput(
                source=name,
                source_id=case_id,
                source_revision=revision,
                raw_relpath=rel,
                raw_record_key=case_id,
                title=str(metadata.get("meeting_title", case_id)),
                language="vi/en",
                turns=_parse_Colon_turns(text, case_id),
                canonical_family_id=f"synthetic_meeting_to_task:{case_id}",
                meeting_date=str(metadata.get("meeting_date", "")),
            )
        return

    if entry.get("kind") == "mined_raw_jsonl":
        rel = "raw_threads.jsonl"
        for idx, line in enumerate((raw_dir / rel).read_text(encoding="utf-8").splitlines()):
            if not line.strip():
                continue
            item = json.loads(line)
            turns = [
                RawTurnInput(
                    speaker=str(t.get("speaker", "Unverified")),
                    text=str(t.get("text", "")),
                    speaker_status=t.get("speaker_status", "unknown"),
                    timestamp=str(t.get("timestamp", "")),
                    parent_turn_id=t.get("parent_turn_id"),
                )
                for t in item.get("turns", [])
            ]
            yield RawConversationInput(
                source=name,
                source_id=str(item["source_id"]),
                source_revision=revision,
                raw_relpath=rel,
                raw_record_key=f"line:{idx}",
                title=str(item.get("title", item["source_id"])),
                language=str(item.get("language", "vi")),
                turns=turns,
                canonical_family_id=str(item.get("canonical_family_id", f"{name}:{item['source_id']}")),
                meeting_date=str(item.get("meeting_date", "")),
                strip_html=bool(item.get("strip_html", False)),
                pseudonymize_authors=bool(item.get("pseudonymize_authors", True)),
                redact_handles=True,
            )
        return

    raise ValueError(f"Unsupported curation source: {name}")


def select_pilot_slice(candidates: list[RawConversationInput], limit: int) -> list[RawConversationInput]:
    """Deterministic stratified pilot slice mixing work-hinted, general, and local-gate edge rows."""
    if len(candidates) <= limit:
        return candidates
    edge_cases: list[RawConversationInput] = []
    work_hits: list[RawConversationInput] = []
    others: list[RawConversationInput] = []
    for c in candidates:
        joined = "\n".join(t.text for t in c.turns)
        if len(c.turns) < 2 or estimate_code_ratio(joined) > 0.45 or scan_outbound_pii_risk(joined):
            edge_cases.append(c)
        elif has_work_or_schedule_hint(c):
            work_hits.append(c)
        else:
            others.append(c)

    edge_quota = min(len(edge_cases), max(1, int(limit * 0.16)))
    work_quota = min(len(work_hits), max(1, int(limit * 0.54)))
    other_quota = max(0, limit - edge_quota - work_quota)
    selected = work_hits[:work_quota] + others[:other_quota] + edge_cases[:edge_quota]
    if len(selected) < limit:
        for pool in (work_hits[work_quota:], others[other_quota:], edge_cases[edge_quota:]):
            if len(selected) >= limit:
                break
            selected.extend(pool[: limit - len(selected)])
    return selected[:limit]


def preload_baseline_dedup_index(
    deduplicator: CrossSourceDeduplicator,
    registry: dict,
    root: Path,
    exclude_sources: set[str],
) -> int:
    loaded = 0
    for baseline in ("qmsum", "synthetic_meeting_to_task"):
        if baseline in exclude_sources or baseline not in registry:
            continue
        entry = registry[baseline]
        raw_dir = root / entry["target"]
        if not (raw_dir / "receipt.json").exists():
            continue
        for cand in iter_raw_candidates(baseline, entry, root):
            fam = cand.canonical_family_id or f"{cand.source}:{cand.source_id}"
            split = cand.native_split or stable_split(fam)
            deduplicator.register_existing(
                source=cand.source,
                source_id=cand.source_id,
                title=cand.title,
                utterances=[t.text for t in cand.turns],
                canonical_family_id=fam,
                split=split,
            )
            loaded += 1
    return loaded


def register_dvc_pointer(target: Path, push_allowed: bool) -> Path:
    relative = target.relative_to(ROOT).as_posix()
    subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet", relative], cwd=ROOT, check=True)
    pointer = target.with_suffix(".dvc")
    data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
    data["outs"][0]["push"] = bool(push_allowed)
    pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return pointer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", action="append", required=True, help="Dataset ID in datasets.toml")
    parser.add_argument("--config", type=Path, default=Path("configs/curation.toml"))
    parser.add_argument(
        "--ai-mode",
        choices=("off", "sync_isolated"),
        default="off",
        help="off runs 100%% offline local curation + gate; sync_isolated calls Gemini 3.8 Flash",
    )
    parser.add_argument("--pilot-limit", type=int, default=0, help="0 processes all records")
    parser.add_argument("--register-dvc", action="store_true", help="Create DVC pointer on output")
    parser.add_argument("--overwrite-pilot", action="store_true", help="Replace existing target dir")
    args = parser.parse_args()

    config_path = (ROOT / args.config).resolve()
    config = CurationConfig.model_validate(tomllib.loads(config_path.read_text(encoding="utf-8")))
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]

    unknown = set(args.source) - registry.keys()
    if unknown:
        parser.error(f"Unknown dataset IDs: {sorted(unknown)}")

    deduplicator = CrossSourceDeduplicator(
        jaccard_threshold=config.gate.near_dup_jaccard_threshold,
        shingle_size=config.gate.shingle_size,
    )
    preloaded = preload_baseline_dedup_index(deduplicator, registry, ROOT, set(args.source))
    print(f"DEDUP BASELINE PRELOADED: {preloaded} conversations indexed")

    budget = RunBudgetGuard(config.budget)
    judge: GeminiSourceJudge | None = None
    if args.ai_mode == "sync_isolated":
        cache = JudgeCache(ROOT / "runtime/curation_cache/judge_cache.sqlite3")
        judge = GeminiSourceJudge(config.ai_judge, budget, cache)

    out_root = (ROOT / config.output_root).resolve()
    if not out_root.is_relative_to(ROOT / "data/processed/intelligence"):
        raise ValueError("Curated output_root must stay inside data/processed/intelligence")

    for name in args.source:
        entry = registry[name]
        raw_dir = ROOT / entry["target"]
        receipt_path = verify_raw_receipt(raw_dir, entry)

        out_dir = out_root / name
        if out_dir.exists():
            if not args.overwrite_pilot:
                raise ValueError(
                    f"Curated output already exists: {out_dir} (use new derivation_version or --overwrite-pilot)"
                )
            shutil.rmtree(out_dir)

        all_candidates = list(iter_raw_candidates(name, entry, ROOT))
        candidates = (
            select_pilot_slice(all_candidates, args.pilot_limit)
            if args.pilot_limit > 0
            else all_candidates
        )
        variant_families = (
            {c.canonical_family_id for c in candidates if c.canonical_family_id}
            if name == "seadialogues"
            else set()
        )

        accepted, source_maps, quarantined, stats = curate_candidates(
            candidates,
            config=config,
            deduplicator=deduplicator,
            judge=judge,
            allowed_variant_families=variant_families,
        )
        manifest_path = write_curated_outputs(
            out_dir,
            source=name,
            raw_receipt_path=receipt_path,
            curation_config_path=config_path,
            config=config,
            push_allowed=bool(entry["push_allowed"]),
            accepted=accepted,
            source_maps=source_maps,
            quarantined=quarantined,
            stats=stats,
            budget_summary=budget.summary() if judge is not None else {"ai_mode": "off"},
        )
        pointer = None
        if args.register_dvc:
            pointer = register_dvc_pointer(out_dir, bool(entry["push_allowed"]))
        print(
            json.dumps(
                {
                    "source": name,
                    "accepted": len(accepted),
                    "quarantined": len(quarantined),
                    "manifest": manifest_path.relative_to(ROOT).as_posix(),
                    "dvc_pointer": pointer.relative_to(ROOT).as_posix() if pointer else None,
                    "budget": budget.summary() if judge is not None else {"ai_mode": "off"},
                },
                ensure_ascii=False,
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
