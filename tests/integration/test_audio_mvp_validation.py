"""Harness and preparation checks; real inference is separately logged by campaign."""

import json
import os
from pathlib import Path

import numpy as np
import pytest

from scripts.audio_mvp_validation.prepare import derive
from scripts.audio_mvp_validation.run import pcm_sha, validate_public
from scripts.e1_benchmark.run import sha


def test_controlled_gain_preserves_samples_and_does_not_create_speech():
    audio = np.array([0, .1, -.2], np.float32)
    before = audio.copy()
    result = derive(audio, .05, 2)
    np.testing.assert_array_equal(result[:2], np.zeros(2))
    np.testing.assert_array_equal(result[2:], audio*.05)
    np.testing.assert_array_equal(audio, before)
    assert not np.any(derive(np.zeros(10, np.float32), .05, 2))
    with pytest.raises(ValueError):
        derive(audio, 0)


def test_public_lifecycle_validator_does_not_confuse_revisions_with_duplication():
    first = dict(segment_id="x", revision=1, sequence=0, start_ms=0, end_ms=None, is_final=False)
    final = dict(first, revision=2, end_ms=1000, is_final=True)
    assert not validate_public([first, final], 1)["errors"]
    assert validate_public([final, dict(final, revision=3)], 1)["errors"]


def test_public_validator_detects_duplicate_identity_and_bad_interval():
    row = dict(segment_id="x", revision=1, sequence=0, start_ms=0, end_ms=1000, is_final=True)
    assert "duplicate segment/revision" in validate_public([row, row], 1)["errors"]
    assert "invalid public interval" in validate_public([dict(row, end_ms=1001)], .5)["errors"]


@pytest.fixture
def campaign():
    if not os.environ.get("MVP_RUN"):
        pytest.skip("MVP_RUN required for actual preparation checks")
    return Path(os.environ["MVP_RUN"])


def test_real_preflight_does_not_authorize_unreferenced_diarization_batch(campaign):
    gates = json.loads((campaign/"data_gates.json").read_text(encoding="utf-8"))
    assert not gates["E3"]["authorize_additional_inference"]
    assert gates["E3"]["accuracy"] == "BLOCKED BY REFERENCE DATA"
    assert gates["E4"]["actual_duration_s"] <= 50
    assert "BLOCKED" in gates["E4"]["meeting_acceptance"]


def test_real_frozen_inputs_and_review_provenance(campaign):
    cases = [json.loads(line) for line in (campaign/"cases.jsonl").open(encoding="utf-8")]
    baseline = json.loads((campaign/"baseline.json").read_text(encoding="utf-8"))
    reviews = {r["sample_id"]: r for r in baseline["reviews"]}
    assert 15 <= sum(c["stage"] == "E2" for c in cases) <= 25
    assert sum(c["stage"] == "E4" for c in cases) == 1
    assert sum(c["category"] == "digital_zero" for c in cases) == 5
    for case in cases:
        assert sha(case["input_path"]) == case["input_file_sha256"]
        audio = np.load(case["input_path"], allow_pickle=False)
        assert audio.dtype == np.float32 and np.isfinite(audio).all() and audio.ndim == 1
        assert pcm_sha(audio) == case["input_pcm_sha256"]
        if case["category"] == "digital_zero":
            assert np.count_nonzero(audio) == 0
        if "REVIEWER_MATCH" in case["designation"]:
            assert reviews[case["source_id"]]["verdict"] == "MATCH"
            assert case["reference_sha256"] == reviews[case["source_id"]]["selected_reference_sha256"]
