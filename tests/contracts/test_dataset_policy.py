"""Dataset policies must survive a plain dvc push; no real samples enter Git."""

import importlib.util
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def test_restricted_dataset_pointers_explicitly_disable_push():
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    for name, entry in registry.items():
        if "target" not in entry:
            continue
        pointers = [(ROOT / entry["target"]).with_suffix(".dvc"),
                    ROOT / "data/annotations/intelligence/router_candidates" / f"{name}.dvc"]
        for pointer in pointers:
            if pointer.exists() and not entry["push_allowed"]:
                assert "push: false" in pointer.read_text(encoding="utf-8")


def test_synthetic_without_a_license_is_excluded_from_training():
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    assert registry["synthetic_meeting_to_task"]["training_allowed"] is False


def test_upstream_path_validation_blocks_escape(tmp_path):
    pytest.importorskip("yaml")
    spec = importlib.util.spec_from_file_location("fetch_data", ROOT / "scripts/fetch_intelligence_data.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for unsafe in ("../escape", "/absolute", "D:/escape", "..\\escape"):
        with pytest.raises(ValueError):
            module.safe_child(tmp_path, unsafe)
