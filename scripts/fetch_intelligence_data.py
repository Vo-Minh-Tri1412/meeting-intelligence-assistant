"""Fetch pinned corpora, verify receipts, and register per-corpus DVC pointers. No training."""

import argparse
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tomllib
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

import httpx
import yaml

from meeting_intelligence.ml.source_policy import local_policy

ROOT = Path(__file__).resolve().parents[1]


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def safe_child(root: Path, relative: str) -> Path:
    parts = PurePosixPath(relative)
    if parts.is_absolute() or ".." in parts.parts or "\\" in relative or ":" in relative:
        raise ValueError("Unsafe path in upstream dataset")
    target = (root / relative).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError("Dataset path escaped its output directory")
    return target


def write_file(root: Path, relative: str, data: bytes) -> None:
    target = safe_child(root, relative)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def download(client: httpx.Client, url: str) -> bytes:
    response = client.get(url)
    response.raise_for_status()
    return response.content


def validate_hf_payload(target: Path, entry: dict, paths: list[str]) -> dict:
    payload_paths = [p for p in paths if PurePosixPath(p).name not in {"README.md", "LICENSE"}]
    if not payload_paths:
        raise ValueError("Refusing dataset download that matched only README/LICENSE files")
    if "expected_cases" in entry:
        cases = len(list((target / "data").glob("*/transcript.txt")))
        if cases != entry["expected_cases"]:
            raise ValueError("Unexpected synthetic meeting case count")
        return {"cases": cases}
    record_format = entry.get("record_format")
    if record_format == "json_array_conversations":
        json_paths = [p for p in payload_paths if p.endswith(".json")]
        if not json_paths:
            raise ValueError("Expected JSON conversation payload files")
        total = 0
        multi_turn = 0
        for rel in json_paths:
            rows = json.loads((target / rel).read_text(encoding="utf-8"))
            if not isinstance(rows, list) or not rows:
                raise ValueError(f"Expected non-empty JSON array in {rel}")
            for index, row in enumerate(rows):
                turns = row.get("conversations") if isinstance(row, dict) else None
                if not isinstance(turns, list) or not turns:
                    raise ValueError(f"Invalid conversation schema at {rel}[{index}]")
                if any(
                    not isinstance(turn, dict)
                    or not str(turn.get("from", "")).strip()
                    or not isinstance(turn.get("value"), str)
                    for turn in turns
                ):
                    raise ValueError(f"Invalid turn entry at {rel}[{index}]")
                total += 1
                if len(turns) >= 2:
                    multi_turn += 1
        min_expected = entry.get("expected_min_records", 1)
        if total < min_expected:
            raise ValueError(f"Expected at least {min_expected} records, found {total}")
        return {"files": len(paths), "records": total, "multi_turn_records": multi_turn}
    if "expected_min_records" in entry:
        raise ValueError(f"expected_min_records requires a supported record_format: {record_format}")
    return {"files": len(paths)}


def fetch(client: httpx.Client, entry: dict, target: Path) -> dict:
    kind = entry["kind"]
    if kind == "massive_tar":
        archive = download(client, entry["url"])
        if hashlib.sha256(archive).hexdigest() != entry["archive_sha256"]:
            raise ValueError("Upstream MASSIVE archive differs from its pinned SHA-256")
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
            for member in bundle:
                if member.isfile() and (
                    member.name.endswith("/data/vi-VN.jsonl")
                    or PurePosixPath(member.name).name == "LICENSE"
                ):
                    stream = bundle.extractfile(member)
                    if stream is not None:
                        write_file(target, PurePosixPath(member.name).name, stream.read())
        records = [json.loads(line) for line in (target / "vi-VN.jsonl").read_text(
            encoding="utf-8").splitlines() if line]
        if len(records) != entry["expected_records"] or any(
            row["locale"] != "vi-VN" for row in records
        ):
            raise ValueError("Unexpected MASSIVE Vietnamese record count/locale")
        return {"archive_sha256": hashlib.sha256(archive).hexdigest(), "records": len(records)}
    if kind == "github_zip":
        url = f"https://codeload.github.com/{entry['repo']}/zip/{entry['revision']}"
        archive = download(client, url)
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            for member in bundle.infolist():
                relative = member.filename.partition("/")[2]
                if not member.is_dir() and (
                    relative in {"README.md", "LICENSE"}
                    or (relative.startswith(entry["prefix"]) and not relative.endswith(".py"))
                ):
                    write_file(target, relative, bundle.read(member))
        return {"archive_sha256": hashlib.sha256(archive).hexdigest()}
    if kind == "huggingface":
        api = f"https://huggingface.co/api/datasets/{entry['repo']}/revision/{entry['revision']}"
        info = client.get(api)
        info.raise_for_status()
        available = [item["rfilename"] for item in info.json()["siblings"]]
        available_set = set(available)
        if "include_files" in entry:
            missing = [name for name in entry["include_files"] if name not in available_set]
            if missing:
                raise ValueError(f"Missing declared upstream files: {missing}")
            paths = list(dict.fromkeys(entry["include_files"]))
            for doc in ("README.md", "LICENSE"):
                if doc in available_set and doc not in paths:
                    paths.append(doc)
        else:
            prefixes = tuple(entry.get("include_prefixes", ["data/"]))
            paths = [
                name for name in available
                if name.startswith(prefixes) or name in {"README.md", "LICENSE"}
            ]
        payload_paths = [p for p in paths if PurePosixPath(p).name not in {"README.md", "LICENSE"}]
        if not payload_paths:
            raise ValueError("Refusing dataset download that matched only README/LICENSE files")

        def get_one(relative: str) -> None:
            url = (f"https://huggingface.co/datasets/{entry['repo']}/resolve/"
                   f"{entry['revision']}/{relative}")
            write_file(target, relative, download(client, url))

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(get_one, paths))
        return validate_hf_payload(target, entry, paths)
    raise ValueError(f"Unsupported source kind: {kind}")


def verify(target: Path, entry: dict) -> dict:
    receipt = json.loads((target / "receipt.json").read_text(encoding="utf-8"))
    if receipt["source"] != entry:
        raise ValueError(f"Registry changed for {target.name}; use a new versioned target")
    actual = {path.relative_to(target).as_posix(): sha256(path)
              for path in target.rglob("*") if path.is_file() and path.name != "receipt.json"}
    if receipt["sha256"] != actual:
        raise ValueError(f"Corpus integrity mismatch: {target.name}")
    return receipt


def register(target: Path, entry: dict) -> Path:
    relative = target.relative_to(ROOT).as_posix()
    pointer = target.with_suffix(".dvc")
    if not pointer.exists():
        subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet", relative],
                       cwd=ROOT, check=True)
    data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
    data["outs"][0]["push"] = entry["push_allowed"]
    pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return pointer


def write_catalog(registry: dict) -> None:
    catalog = {"schema_version": "1.0", "datasets": {}}
    local_uses = local_policy(ROOT).get("local_research", {})
    for name, entry in registry.items():
        item = {"source": entry, "status": "unavailable"}
        if "target" in entry:
            target = ROOT / entry["target"]
            if (target / "receipt.json").exists():
                receipt = verify(target, entry)
                item.update({
                    "status": "downloaded" if entry["training_allowed"] else "quarantined",
                    "receipt_sha256": sha256(target / "receipt.json"),
                    "files": len(receipt["sha256"]), "statistics": receipt["statistics"],
                    "dvc_pointer": target.with_suffix(".dvc").relative_to(ROOT).as_posix(),
                })
                if local_uses.get(name, {}).get("enabled"):
                    item["local_research"] = local_uses[name]
                    item["status"] = "local_research"
        catalog["datasets"][name] = item
    (ROOT / "docs/data/intelligence_catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", action="append", help="Registry ID; default: all available")
    parser.add_argument("--verify", action="store_true", help="Offline receipt/DVC verification")
    parser.add_argument("--push", action="store_true", help="Push only redistribution-allowed data")
    args = parser.parse_args()
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    names = args.dataset or list(registry)
    unknown = set(names) - registry.keys()
    if unknown:
        parser.error(f"Unknown datasets: {sorted(unknown)}")
    with httpx.Client(timeout=120, follow_redirects=True) as client:
        for name in names:
            entry = registry[name]
            if entry["kind"] == "unavailable":
                print(f"UNAVAILABLE {name}: {entry['reason']}")
                continue
            target = safe_child(ROOT, entry["target"])
            if not (target / "receipt.json").exists():
                if args.verify:
                    raise ValueError(f"Missing receipt: {name}")
                created_fresh = not target.exists()
                target.mkdir(parents=True, exist_ok=True)
                try:
                    stats = fetch(client, entry, target)
                except Exception:
                    if created_fresh:
                        shutil.rmtree(target, ignore_errors=True)
                    raise
                receipt = {
                    "schema_version": "1.0", "dataset": name, "source": entry,
                    "statistics": stats,
                    "sha256": {path.relative_to(target).as_posix(): sha256(path)
                               for path in sorted(target.rglob("*")) if path.is_file()},
                }
                (target / "receipt.json").write_text(
                    json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            receipt = verify(target, entry)
            pointer = register(target, entry)
            print(f"VERIFIED {name}: {len(receipt['sha256'])} files; push={entry['push_allowed']}")
            write_catalog(registry)
            if args.push and entry["push_allowed"]:
                subprocess.run([sys.executable, "-m", "dvc", "push", "--quiet",
                                pointer.relative_to(ROOT).as_posix()], cwd=ROOT, check=True)
    write_catalog(registry)


if __name__ == "__main__":
    main()
