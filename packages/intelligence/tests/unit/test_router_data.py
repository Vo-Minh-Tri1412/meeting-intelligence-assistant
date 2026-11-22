"""Fictional samples only: review gates, source policy and leakage protections."""

import json

import pytest

from meeting_intelligence.ml import train
from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.data import (
    RouterSample,
    file_sha256,
    read_manifest,
    validate_splits,
    write_samples,
)


def sample(identifier, split="train", **kwargs):
    fields = dict(sample_id=identifier, source="fictional", source_id=identifier,
                  group_id=identifier, split=split, text=f"fictional {identifier}",
                  call_llm=1, needs_deep=0, reviewed=True,
                  reviewer="fixture-reviewer", label_reason="fixture label")
    fields.update(kwargs)
    return RouterSample(**fields)


def complete_samples():
    return [sample("a", needs_deep=1), sample("b"),
            sample("c", call_llm=0, needs_deep=None),
            sample("d", "validation"), sample("e", "test")]


def test_unknown_effort_labels_remain_unknown_and_call_zero_cannot_have_effort():
    assert sample("unknown", needs_deep=None).needs_deep is None
    with pytest.raises(ValueError, match="needs_deep"):
        sample("invalid", call_llm=0)


def test_reviewed_data_gate_accepts_complete_data_and_rejects_unreviewed_or_unlicensed():
    rows = complete_samples()
    assert validate_splits(rows, {"fictional"})["train"]["samples"] == 3
    with pytest.raises(ValueError, match="Source not approved"):
        validate_splits(rows, set())
    rows[0] = rows[0].model_copy(update={"reviewed": False})
    with pytest.raises(ValueError, match="Unreviewed"):
        validate_splits(rows, {"fictional"})


@pytest.mark.parametrize("updates", [{"group_id": "a"}, {"text": "FICTIONAL   a"}])
def test_cross_split_group_or_normalized_text_leakage_is_rejected(updates):
    rows = complete_samples()
    rows[-1] = sample("e", "test", needs_deep=1, **updates)
    with pytest.raises(ValueError, match="leakage"):
        validate_splits(rows, {"fictional"})


def test_unknown_effort_is_not_sufficient_to_train_both_heads():
    rows = [row.model_copy(update={"needs_deep": None}) for row in complete_samples()]
    with pytest.raises(ValueError, match="effort labels"):
        validate_splits(rows, {"fictional"})


def test_identical_inputs_with_conflicting_labels_are_rejected():
    rows = complete_samples()
    rows.append(sample("conflict", text="fictional a", call_llm=0, needs_deep=None))
    with pytest.raises(ValueError, match="Conflicting labels"):
        validate_splits(rows, {"fictional"})


def test_preflight_accepts_verified_fictional_splits_and_detects_tampering(tmp_path, monkeypatch):
    monkeypatch.setattr(train, "ROOT", tmp_path)
    config = TrainConfig(data_dir="data/processed/intelligence/fixture",
                         output_dir="artifacts/intelligence/fixture", fast_model="fast",
                         deep_model="deep", prompt_version="fixture")
    registry = tmp_path / "configs/datasets.toml"
    registry.parent.mkdir()
    registry.write_text(
        '[datasets.fictional]\ntraining_allowed=true\ntarget="data/raw/intelligence/fictional"\n',
        encoding="utf-8")
    receipt = tmp_path / "data/raw/intelligence/fictional/receipt.json"
    receipt.parent.mkdir(parents=True)
    receipt.write_text('{"fixture":true}\n', encoding="utf-8")
    directory = tmp_path / config.data_dir
    directory.mkdir(parents=True)
    rows = complete_samples()
    for split in ("train", "validation", "test"):
        write_samples(directory / f"{split}.jsonl", [row for row in rows if row.split == split])
    (directory / "manifest.json").write_text(json.dumps({
        "schema_version": "1.0", "label_policy": "router-v1", "registry_sha256": file_sha256(registry),
        "source_receipts": {"fictional": file_sha256(receipt)}, "files": {
            f"{split}.jsonl": file_sha256(directory / f"{split}.jsonl")
            for split in ("train", "validation", "test")
        },
    }), encoding="utf-8")
    assert train.preflight(config)[1]["train"]["samples"] == 3
    (directory / "train.jsonl").write_text("tampered\n", encoding="utf-8")
    with pytest.raises(ValueError, match="changed since validation"):
        train.preflight(config)


def test_manifest_cannot_skip_a_split_or_escape_the_directory(tmp_path):
    (tmp_path / "manifest.json").write_text(json.dumps({"files": {}}), encoding="utf-8")
    with pytest.raises(ValueError, match="three splits"):
        read_manifest(tmp_path)
    (tmp_path / "manifest.json").write_text(
        json.dumps({"files": {"../secret": "unused"}}), encoding="utf-8")
    with pytest.raises(ValueError, match="Unexpected file"):
        read_manifest(tmp_path)


def test_training_entrypoint_defaults_to_preflight_and_never_calls_optimizer(monkeypatch, capsys):
    config = TrainConfig(data_dir="data/processed/intelligence/fictional",
                         output_dir="artifacts/intelligence/fictional",
                         fast_model="fixture-fast", deep_model="fixture-deep", prompt_version="fixture")
    monkeypatch.setattr(train, "load_config", lambda _: config)
    def preflight(_, *, development):
        assert not development
        return {}, {"fictional": "preflight"}

    monkeypatch.setattr(train, "preflight", preflight)

    def forbidden(*args):
        pytest.fail("Training must never start without --execute")

    monkeypatch.setattr(train, "execute_training", forbidden)
    assert train.main([]) == 0
    assert "preflight_only" in capsys.readouterr().out


def test_output_directory_must_stay_inside_artifacts():
    with pytest.raises(ValueError, match="output_dir"):
        TrainConfig(data_dir="data/processed/intelligence/fictional", output_dir="../../other",
                    fast_model="fixture-fast", deep_model="fixture-deep", prompt_version="fixture")
