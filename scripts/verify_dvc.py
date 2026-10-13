"""Check DVC add/push/pull with fictional data in a disposable repository."""

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--drive", action="store_true", help="Use the configured Drive remote")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    git_directory = root / ".git"
    if git_directory.is_file():
        parent = root / "output" / "dvc-checks"
    else:
        parent = git_directory
    parent.mkdir(parents=True, exist_ok=True)
    parent = parent.resolve()

    with tempfile.TemporaryDirectory(prefix="dvc-check-", dir=parent) as temporary:
        temporary_root = Path(temporary).resolve()
        if not temporary_root.is_relative_to(parent):
            raise RuntimeError("Temporary repository escaped its intended directory.")
        repository = temporary_root / "repository"
        repository.mkdir()

        def run(*arguments: str) -> None:
            completed = subprocess.run(
                arguments, cwd=repository, capture_output=True, text=True, encoding="utf-8"
            )
            if completed.returncode:
                raise RuntimeError(completed.stderr.strip() or "DVC verification command failed.")

        def dvc(*arguments: str) -> None:
            run(sys.executable, "-m", "dvc", *arguments)

        run("git", "init", "--quiet")
        dvc("init", "--quiet")
        dvc("config", "core.analytics", "false")
        if args.drive:
            for filename in ("config", "config.local"):
                source = root / ".dvc" / filename
                if not source.is_file():
                    raise RuntimeError("Configure the Drive remote and local OAuth first.")
                shutil.copyfile(source, repository / ".dvc" / filename)
        else:
            dvc("remote", "add", "--default", "local-check", str(temporary_root / "store"))

        output = repository / "data" / "raw" / "intelligence"
        output.mkdir(parents=True)
        (repository / ".gitignore").write_text(
            "data/raw/**\n!data/raw/**/\n!data/raw/**/*.dvc\n", encoding="utf-8"
        )
        payload = output / "fictional-check.txt"
        expected = b"Fictional DVC connectivity fixture. No real meeting or training data.\n"
        payload.write_bytes(expected)
        dvc("add", "--quiet", "data/raw/intelligence")
        dvc("push", "--quiet")
        payload.unlink()
        # A fresh cache proves the pull reads the remote; DVC cache objects can
        # be read-only on Windows, so do not delete them manually.
        dvc("config", "cache.dir", str(temporary_root / "fresh-cache"))
        dvc("pull", "--quiet")
        if payload.read_bytes() != expected:
            raise RuntimeError("Restored data does not match its original content.")
        print(f"DVC {'Google Drive' if args.drive else 'local'} add/push/pull round-trip passed.")


if __name__ == "__main__":
    main()
