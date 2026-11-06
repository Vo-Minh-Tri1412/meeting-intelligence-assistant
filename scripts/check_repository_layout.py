"""Prevent parallel audio implementations outside the installed module."""

import subprocess
from pathlib import PurePosixPath


def main() -> None:
    paths = subprocess.check_output(["git", "ls-files", "-z"]).decode("utf-8").split("\0")
    forbidden = {"ASR", "VAD", "Dictionary", "ASR_Benchmark"}
    misplaced = [p for p in paths if p and PurePosixPath(p).parts[0] in forbidden]
    if misplaced:
        raise SystemExit("Audio implementation belongs under packages/audio; evaluation under evaluation/asr:\n"
                         + "\n".join(misplaced))
    print("Repository layout passed: audio code stays in its owning module.")


if __name__ == "__main__":
    main()
