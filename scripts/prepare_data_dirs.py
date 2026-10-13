"""Create ignored data namespaces shared by the ASR and intelligence teams."""

from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    paths = [
        root / "data" / kind / team
        for kind in ("raw", "annotations", "processed")
        for team in ("asr", "intelligence")
    ]
    paths.append(root / "artifacts" / "asr")
    for path in paths:
        path.mkdir(parents=True, exist_ok=True)
    print(f"Prepared {len(paths)} local data directories; existing content was preserved.")


if __name__ == "__main__":
    main()
