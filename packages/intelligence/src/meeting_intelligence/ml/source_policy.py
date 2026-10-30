"""Owner's local-use choices are separate from immutable publisher/source receipts."""

import tomllib
from pathlib import Path


def local_policy(root: Path) -> dict:
    path = root / "configs/annotation.toml"
    return tomllib.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def approved_training_sources(root: Path, registry: dict) -> set[str]:
    overrides = local_policy(root).get("local_research", {})
    return {name for name, entry in registry.items() if entry.get("training_allowed") or (
        overrides.get(name, {}).get("enabled")
        and overrides[name].get("training_export_allowed")
        and not overrides[name].get("push_allowed", True)
    )}
