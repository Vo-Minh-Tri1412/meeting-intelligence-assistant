"""Portable locations for local audio artifacts; payloads are managed by root DVC."""

import os
from pathlib import Path


def project_root() -> Path:
    configured = os.environ.get("MIA_PROJECT_ROOT")
    if configured:
        return Path(configured).expanduser().resolve()
    for parent in (Path.cwd(), *Path(__file__).resolve().parents):
        if (parent / "pyproject.toml").is_file() and (parent / "packages/audio").is_dir():
            return parent
    return Path.cwd()


def models_root() -> Path:
    configured = os.environ.get("MIA_ASR_MODELS_DIR")
    return Path(configured).expanduser().resolve() if configured else project_root() / "artifacts/asr"
