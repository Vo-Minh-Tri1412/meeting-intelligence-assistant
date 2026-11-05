"""Fetch pinned corpora, verify receipts, and register per-corpus DVC pointers. No training."""

import argparse
import hashlib
import io
import json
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
        paths = [item["rfilename"] for item in info.json()["siblings"]
                 if item["rfilename"].startswith("data/")
                 or item["rfilename"] in {"README.md", "LICENSE"}]

        def get_one(relative: str) -> None:
            url = (f"https://huggingface.co/datasets/{entry['repo']}/resolve/"
                   f"{entry['revision']}/{relative}")
            write_file(target, relative, download(client, url))

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(get_one, paths))
        cases = len(list((target / "data").glob("*/transcript.txt")))
        if "expected_cases" in entry and cases != entry["expected_cases"]:
            raise ValueError("Unexpected synthetic meeting case count")
        return {"cases": cases} if "expected_cases" in entry else {"files": len(paths)}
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
                target.mkdir(parents=True, exist_ok=True)
                stats = fetch(client, entry, target)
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
