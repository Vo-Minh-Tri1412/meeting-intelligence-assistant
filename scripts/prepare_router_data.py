"""Export annotation candidates, or validate reviewed labels into DVC-managed splits."""

import argparse
import hashlib
import json
import subprocess
import sys
import tomllib
from pathlib import Path

import yaml

from meeting_intelligence.ml.data import (
    RouterSample,
    file_sha256,
    read_locked_test,
    read_samples,
    validate_splits,
    write_samples,
)
from meeting_intelligence.ml.source_policy import approved_training_sources

ROOT = Path(__file__).resolve().parents[1]


def dvc_add(target: Path, push: bool = False) -> None:
    subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet",
                    target.relative_to(ROOT).as_posix()], cwd=ROOT, check=True)
    pointer = target.with_suffix(".dvc")
    data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
    data["outs"][0]["push"] = push
    pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")


def candidates(name: str, entry: dict) -> list[RouterSample]:
    root = ROOT / entry["target"]
    rows = []
    if name == "massive_vi":
        for line in (root / "vi-VN.jsonl").read_text(encoding="utf-8").splitlines():
            item = json.loads(line)
            split = {"train": "train", "dev": "validation", "test": "test"}[item["partition"]]
            rows.append(RouterSample(
                sample_id=f"massive_vi:{item['id']}", source=name, source_id=str(item["id"]),
                group_id=f"massive:{item['id']}", split=split, text=item["utt"],
                source_labels={"intent": item["intent"], "scenario": item["scenario"],
                               "annot_utt": item["annot_utt"]},
            ))
    else:
        prefix = "PhoATIS" if name == "phoatis" else "data"
        for native, split in (("train", "train"), ("dev", "validation"), ("test", "test")):
            folder = root / prefix / "syllable-level" / native
            inputs = (folder / "seq.in").read_text(encoding="utf-8").splitlines()
            tags = (folder / "seq.out").read_text(encoding="utf-8").splitlines()
            intents_path = folder / "label"
            intents = intents_path.read_text(encoding="utf-8").splitlines() if intents_path.exists() else None
            if len(inputs) != len(tags) or (intents is not None and len(inputs) != len(intents)):
                raise ValueError(f"Unaligned source records: {name}/{native}")
            for index, text in enumerate(inputs):
                if len(text.split()) != len(tags[index].split()):
                    raise ValueError(f"Unaligned source token tags: {name}/{native}/{index}")
                rows.append(RouterSample(
                    sample_id=f"{name}:{native}:{index}", source=name,
                    source_id=f"{native}:{index}",
                    # Keep the source family together, even across fluent/disfluent variants.
                    group_id=f"phoatis:{native}:{index}", split=split, text=text,
                    source_labels={"token_tags": tags[index],
                                   "intent": intents[index] if intents is not None else None},
                ))
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reviewed", type=Path, action="append", help="Reviewed router-v1 JSONL; repeat per file")
    parser.add_argument("--locked-test", type=Path, help="Locked Phase 2 test JSONL with its adjacent manifest")
    parser.add_argument("--output", default="data/processed/intelligence/router_v1", type=Path)
    args = parser.parse_args()
    if args.locked_test and not args.reviewed:
        parser.error("--locked-test requires reviewed train/validation inputs")
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    if args.reviewed is None:
        for name, entry in registry.items():
            if name not in {"massive_vi", "phoatis", "phoatis_disfluency"} or not entry["training_allowed"]:
                continue
            receipt_path = ROOT / entry["target"] / "receipt.json"
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            if receipt["source"] != entry:
                raise ValueError(f"Source receipt differs from pinned registry: {name}")
            for relative, expected in receipt["sha256"].items():
                if file_sha256(ROOT / entry["target"] / relative) != expected:
                    raise ValueError(f"Source integrity failed: {name}")
            rows = candidates(name, entry)
            out = ROOT / "data/annotations/intelligence/router_candidates" / name
            if out.exists():
                raise ValueError(f"Candidates already exist; preserve reviews and version updates: {out}")
            out.mkdir(parents=True)
            write_samples(out / "records.jsonl", rows)
            (out / "manifest.json").write_text(json.dumps({
                "source_receipt_sha256": file_sha256(receipt_path), "source": name,
                "samples": len(rows), "reviewed": 0, "router_labels": "unassigned",
                "files": {"records.jsonl": file_sha256(out / "records.jsonl")},
            }, indent=2) + "\n", encoding="utf-8")
            dvc_add(out, entry["push_allowed"])
            print(f"CANDIDATES {name}: {len(rows)}; no router labels inferred")
        return
    reviewed_digests = [file_sha256(path) for path in args.reviewed]
    rows = [row for path in args.reviewed for row in read_samples(path)]
    locked = None
    if args.locked_test:
        if any(row.split == "test" for row in rows):
            raise ValueError("Provide Phase 2 test rows only through --locked-test")
        test_rows, payload, digest = read_locked_test(args.locked_test)
        rows.extend(test_rows)
        locked = payload, digest
    summary = validate_splits(rows, approved_training_sources(ROOT, registry))
    out = (ROOT / args.output).resolve()
    if not out.is_relative_to(ROOT / "data/processed/intelligence"):
        raise ValueError("Prepared data must stay under data/processed/intelligence")
    if out.exists():
        raise ValueError("Refusing to overwrite an existing prepared data version")
    out.mkdir(parents=True)
    for split in ("train", "validation", "test"):
        path = out / f"{split}.jsonl"
        if split == "test" and locked is not None:
            path.write_bytes(locked[0])
        else:
            write_samples(path, [row for row in rows if row.split == split])
    manifest = {
        "schema_version": "1.0", "label_policy": "router-v1", "statistics": summary,
        "registry_sha256": file_sha256(ROOT / "configs/datasets.toml"),
        "annotation_policy_sha256": file_sha256(ROOT / "configs/annotation.toml")
        if (ROOT / "configs/annotation.toml").exists() else None,
        "reviewed_sha256": reviewed_digests[0] if len(reviewed_digests) == 1 else
        hashlib.sha256("".join(reviewed_digests).encode("ascii")).hexdigest(),
        "source_receipts": {name: file_sha256(ROOT / registry[name]["target"] / "receipt.json")
                            for name in sorted({row.source for row in rows})},
        "files": {f"{split}.jsonl": file_sha256(out / f"{split}.jsonl") for split in summary},
    }
    if locked is not None:
        manifest["test_lock_sha256"] = locked[1]
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    dvc_add(out, all(registry[row.source]["push_allowed"] for row in rows))
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
