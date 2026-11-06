"""Real-data preparation checks, not ASR inference tests. E1_RUN selects evidence."""

import hashlib
import json
import os
from pathlib import Path

import numpy as np
import pytest


@pytest.fixture(scope="module")
def real_run():
    if not os.environ.get("E1_RUN"):
        pytest.skip("E1_RUN not supplied; no real-data claim")
    root = Path(os.environ["E1_RUN"])
    return root, [json.loads(line) for line in (root/"manifest.jsonl").open(encoding="utf-8")]


def test_real_manifest_tiers_exclusions_and_source_dedup(real_run):
    root, rows = real_run
    assert sum(r["tier"] == "B" for r in rows) == 1000
    assert len(rows) == len({r["source_audio_sha256"] for r in rows})
    assert all(r["d1_decision"] == "CONDITIONALLY_USABLE" and not r["preprocessing"]["zero_signal"]
               for r in rows if r["scorable"])
    assert all(r["category"] == "FPT" for r in rows if r["tier"] == "B")
    assert all(r["preprocessing"]["fresh_decode_equal"] for r in rows if r["scorable"])
    assert (root/"exclusions.jsonl").stat().st_size > 0


def test_real_prepared_pcm_identity_shapes_and_normalized_contract(real_run):
    root, rows = real_run
    for row in rows:
        path = root/row["prepared_path"]
        with path.open("rb") as handle:
            assert hashlib.file_digest(handle, "sha256").hexdigest() == row["prepared_file_sha256"]
        audio = np.load(path, allow_pickle=False)
        assert audio.ndim == 1 and audio.dtype == np.float32 and np.isfinite(audio).all()
        assert np.max(np.abs(audio)) <= 1
        assert hashlib.sha256(audio.astype("<f4").tobytes()).hexdigest() == row["prepared_sha256"]


def test_real_d2_current_snapshot_reviewers_not_other_answer_key(real_run):
    root, rows = real_run
    reviews = json.loads((root/"d2_records.json").read_text(encoding="utf-8"))
    reconciled = json.loads((root/"d2_reconciliation.json").read_text(encoding="utf-8"))
    assert len(reconciled) == len(reviews) == 38
    for row in rows:
        if row["tier"] == "A":
            review = row["reference_provenance"]["review"]
            assert review["verdict"] == "MATCH" and review["selected_reference_key"]
            assert row["reference_sha256"] == review["selected_reference_sha256"]
    assert all(not r["accepted"] for r in reconciled if r["verdict"] != "MATCH")
