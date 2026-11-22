"""Reviewed router samples and leakage checks; no accelerator imports."""

import hashlib
import json
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class RouterSample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    sample_id: str = Field(min_length=1)
    source: str = Field(min_length=1)
    source_id: str = Field(min_length=1)
    group_id: str = Field(min_length=1)
    split: Literal["train", "validation", "test"]
    text: str = Field(min_length=1)
    context: str = ""
    draft_context: str = ""
    source_labels: dict = Field(default_factory=dict)
    annotation: dict = Field(default_factory=dict)
    call_llm: Literal[0, 1] | None = None
    needs_deep: Literal[0, 1] | None = None
    reviewed: bool = False
    reviewer: str = ""
    label_reason: str = ""
    label_policy: str = "router-v1"

    @model_validator(mode="after")
    def consistent_labels(self) -> "RouterSample":
        if not self.text.strip():
            raise ValueError("Empty utterance")
        if self.needs_deep is not None and self.call_llm != 1:
            raise ValueError("needs_deep must be null unless call_llm=1")
        if self.reviewed and (
            self.call_llm is None or not self.reviewer.strip() or not self.label_reason.strip()
        ):
            raise ValueError("Reviewed samples require call label, reviewer and reason")
        if self.reviewed and self.annotation.get("origin", "human") != "human":
            raise ValueError("AI labels must be reviewed by a human before training")
        return self

    @property
    def fingerprint(self) -> str:
        text = "\n".join((self.text, self.context, self.draft_context))
        normalized = " ".join(unicodedata.normalize("NFC", text).casefold().split())
        return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def read_samples(path: Path) -> list[RouterSample]:
    samples = []
    for number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
        if line.strip():
            try:
                samples.append(RouterSample.model_validate_json(line))
            except ValueError as exc:
                raise ValueError(f"Invalid router record at {path.name}:{number}") from exc
    if not samples:
        raise ValueError(f"No samples in {path}")
    return samples


def write_samples(path: Path, samples: list[RouterSample]) -> None:
    path.write_text("".join(row.model_dump_json() + "\n" for row in samples), encoding="utf-8")


def validate_splits(samples: list[RouterSample], allowed_sources: set[str], *, development: bool = False) -> dict:
    expected = ("train", "validation") if development else ("train", "validation", "test")
    ids: set[str] = set()
    groups: dict[str, str] = {}
    texts: dict[str, str] = {}
    labels: dict[str, tuple[int, int | None]] = {}
    counts = Counter()
    for row in samples:
        if row.split not in expected:
            raise ValueError(f"Split is outside the allowed scope: {row.split}")
        if row.source not in allowed_sources:
            raise ValueError(f"Source not approved for training: {row.source}")
        if not row.reviewed or row.call_llm is None or row.label_policy != "router-v1":
            raise ValueError(f"Unreviewed/unknown label policy: {row.sample_id}")
        if row.sample_id in ids:
            raise ValueError(f"Duplicate sample ID: {row.sample_id}")
        ids.add(row.sample_id)
        previous = labels.get(row.fingerprint)
        if previous is not None and (
            previous[0] != row.call_llm or (
                previous[1] is not None and row.needs_deep is not None
                and previous[1] != row.needs_deep
            )
        ):
            raise ValueError(f"Conflicting labels for identical input: {row.sample_id}")
        labels[row.fingerprint] = (
            row.call_llm, row.needs_deep if row.needs_deep is not None
            else previous[1] if previous else None,
        )
        for index, key, kind in (
            (groups, row.group_id, "group"), (texts, row.fingerprint, "normalized text"),
        ):
            if key in index and index[key] != row.split:
                raise ValueError(f"Cross-split {kind} leakage: {row.sample_id}")
            index[key] = row.split
        counts[row.split] += 1
    if any(counts[split] == 0 for split in expected):
        raise ValueError(f"Reviewed splits must all be nonempty: {', '.join(expected)}")
    train = [row for row in samples if row.split == "train"]
    if {row.call_llm for row in train} != {0, 1}:
        raise ValueError("Training call labels must contain both 0 and 1")
    if {row.needs_deep for row in train if row.needs_deep is not None} != {0, 1}:
        raise ValueError("Training effort labels must contain both 0 and 1; unknown is not 0")
    if not any(row.needs_deep is not None for row in samples if row.split == "validation"):
        raise ValueError("Validation needs known effort labels for two-head checkpoint selection")
    return {split: {
        "samples": counts[split],
        "call_positive": sum(row.call_llm == 1 for row in samples if row.split == split),
        "effort_known": sum(row.needs_deep is not None for row in samples if row.split == split),
    } for split in expected}


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_locked_test(path: Path) -> tuple[list[RouterSample], bytes, str]:
    manifest = json.loads(path.with_name(path.stem + ".manifest.json").read_text(encoding="utf-8"))
    payload = path.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if (manifest.get("split"), manifest.get("input_policy"), manifest.get("test_sha256")) != (
        "test", "live-window-v1", digest,
    ):
        raise ValueError("Locked Phase 2 test digest or input policy does not match")
    rows = [RouterSample.model_validate_json(line)
            for line in payload.decode("utf-8-sig").splitlines() if line.strip()]
    if len(rows) != manifest.get("windows") or any(row.split != "test" for row in rows):
        raise ValueError("Locked Phase 2 test row count or split does not match")
    return rows, payload, digest


def read_manifest(directory: Path, *, development: bool = False) -> dict:
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    expected = {"train.jsonl", "validation.jsonl", "test.jsonl"}
    if set(manifest["files"]) - expected:
        raise ValueError("Unexpected file in prepared manifest")
    if set(manifest["files"]) != expected:
        raise ValueError("Prepared manifest must cover all three splits")
    for name in expected - ({"test.jsonl"} if development else set()):
        if file_sha256(directory / name) != manifest["files"][name]:
            raise ValueError(f"Prepared data changed since validation: {name}")
    return manifest
