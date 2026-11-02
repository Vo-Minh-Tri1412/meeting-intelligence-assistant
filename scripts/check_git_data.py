"""Reject real datasets, model payloads and local credentials in the Git index."""

import subprocess
from pathlib import PurePosixPath


def main() -> None:
    paths = subprocess.check_output(["git", "ls-files", "-z"]).decode("utf-8").split("\0")
    roots = (
        "data/raw/", "data/annotations/", "data/processed/", "artifacts/",
        "runtime/", "evaluation/reports/", ".secrets/", ".dvc/cache/", ".dvc/tmp/",
    )
    binary_suffixes = {".pt", ".pth", ".ckpt", ".safetensors", ".npz", ".db", ".sqlite", ".sqlite3",
                       ".onnx", ".bin", ".wav", ".flac", ".mp3"}
    rejected = []
    for value in filter(None, paths):
        path = PurePosixPath(value)
        allowed_marker = path.name in {".gitkeep", "README.md"}
        allowed_pointer = path.suffix == ".dvc" and value.startswith(
            ("data/raw/", "data/annotations/", "data/processed/", "artifacts/")
        )
        private_payload = value.startswith(roots) and not allowed_marker and not allowed_pointer
        credentials = (
            value == ".dvc/config.local"
            or path.name.startswith("client_secret")
            or "service-account" in path.name
        )
        if private_payload or credentials or path.suffix.lower() in binary_suffixes:
            rejected.append(value)
    if rejected:
        raise SystemExit("Files must stay outside Git:\n" + "\n".join(rejected))
    print("Git data policy passed: no dataset/model/runtime payloads or local credentials tracked.")


if __name__ == "__main__":
    main()
