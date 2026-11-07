"""Launch with uv run --locked --no-sync py -m apps.dataset_review.main."""

import argparse
import threading
import webbrowser
from pathlib import Path

import uvicorn

from .app import create_app


def main():
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="Công cụ review dữ liệu local — D2")
    parser.add_argument("--audit-dir", type=Path, default=root/"artifacts/dataset_audit/d1/full")
    parser.add_argument("--roots-config", type=Path, default=root/"artifacts/dataset_audit/d1/local_roots.json")
    parser.add_argument("--database", type=Path, default=root/"runtime/dataset_review_d2/reviews.sqlite")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("Port phải nằm trong 1024–65535.")
    app = create_app(args.audit_dir, args.roots_config, args.database)
    if not args.no_browser:
        timer = threading.Timer(1.5, lambda: webbrowser.open(f"http://127.0.0.1:{args.port}"))
        timer.daemon = True
        timer.start()
    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)


if __name__ == "__main__":
    main()
