"""Fetch pinned ASR artifacts, verify SHA-256 and register local-only DVC pointers."""

import argparse
import hashlib
import json
import subprocess
import sys
import tomllib
import urllib.request
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def acquire(name: str, entry: dict, verify_only: bool) -> None:
    target = (ROOT / entry["target"]).resolve()
    if not target.is_relative_to(ROOT / "artifacts/asr") and not target.is_relative_to(ROOT / "data/raw/asr"):
        raise ValueError("Audio payloads must stay in the ASR DVC namespaces")
    for item in entry["files"]:
        destination = (target / item["path"]).resolve()
        if not destination.is_relative_to(target):
            raise ValueError("Invalid artifact path")
        if not destination.exists():
            if verify_only:
                raise ValueError(f"Missing artifact: {destination}")
            destination.parent.mkdir(parents=True, exist_ok=True)
            url = f"https://huggingface.co/{entry['repo']}/resolve/{entry['revision']}/{item['path']}"
            partial = destination.with_name(destination.name + ".part")
            request = urllib.request.Request(url, headers={"User-Agent": "meeting-audio-artifacts/1"})
            with urllib.request.urlopen(request, timeout=120) as response, partial.open("wb") as out:
                while block := response.read(1024 * 1024):
                    out.write(block)
            if digest(partial) != item["sha256"]:
                raise ValueError(f"SHA-256 mismatch: {name}/{item['path']}")
            partial.replace(destination)
        if digest(destination) != item["sha256"]:
            raise ValueError(f"SHA-256 mismatch: {name}/{item['path']}")
    receipt = target / "receipt.json"
    expected = {"schema_version": "1.0", "source": entry}
    if verify_only and not receipt.is_file():
        raise ValueError(f"Missing source receipt: {name}")
    if receipt.exists() and json.loads(receipt.read_text(encoding="utf-8")) != expected:
        raise ValueError(f"Receipt changed: {name}; choose a new artifact version")
    if not verify_only:
        receipt.write_text(json.dumps(expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet", target.relative_to(ROOT).as_posix()],
                       cwd=ROOT, check=True)
        pointer = target.with_suffix(".dvc")
        data = yaml.safe_load(pointer.read_text(encoding="utf-8"))
        data["outs"][0]["push"] = False
        pointer.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    pointer = target.with_suffix(".dvc")
    if not pointer.is_file() or yaml.safe_load(pointer.read_text(encoding="utf-8"))["outs"][0].get("push") is not False:
        raise ValueError(f"Missing local-only DVC pointer: {name}")
    print(f"VERIFIED {name}: {len(entry['files'])} files; local-only DVC")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="Verify existing files; do not download")
    parser.add_argument("--source", action="append", help="Registry name; repeat to select several")
    args = parser.parse_args()
    entries = tomllib.loads((ROOT / "configs/audio_artifacts.toml").read_text(encoding="utf-8"))["artifacts"]
    for name in args.source or entries:
        if name not in entries:
            parser.error(f"Unknown audio source: {name}")
        acquire(name, entries[name], args.verify)


if __name__ == "__main__":
    main()
