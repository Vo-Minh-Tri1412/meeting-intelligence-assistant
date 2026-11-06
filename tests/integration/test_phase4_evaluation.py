"""Metric plumbing on labeled synthetic traces, NOT real-model evaluation."""

import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("phase4_evaluator", Path(__file__).resolve().parents[2]/
                                            "scripts/evaluate_phase4_results.py")
scorer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scorer)


def record(**changes):
    row = {"sample_id": "fixture", "sample_rate": 16000, "execution": "test_double",
           "reference_text": "Xin chào", "hypothesis_text": "xin cháo",
           "reference_turns": [{"start_ms": 0, "end_ms": 1000, "speaker": "person"}],
           "hypothesis_turns": [{"start_ms": 0, "end_ms": 1000, "speaker": "e0:A"}]}
    return row | changes


def test_f_vietnamese_wer_cer_and_label_permutation():
    out = scorer.score([record()])["samples"][0]
    assert out["wer"] == .5 and out["cer"] == 1/8 and out["der"] == 0
    assert out["false_named_speaker_time_rate"] == 0


def test_f_unknown_is_not_mapped_to_reference_identity():
    out = scorer.score([record(hypothesis_turns=[{"start_ms": 0, "end_ms": 1000,
                                                 "speaker": None}])])["samples"][0]
    assert out["unknown_speaker_time_rate"] == 1 and out["der"] == 1
    assert out["speaker_label_mapping"] == {}


def test_f_missing_labels_models_latency_resources_stay_unverified():
    out = scorer.score([record(reference_text=None, reference_turns=None)])
    assert "NOT VERIFIED" in out["provenance_status"]
    sample = out["samples"][0]
    assert sample["wer"] is None and sample["der"] is None
    assert sample["first_partial_latency_ms"] is None and sample["resources"]["peak_gpu_bytes"] is None


@pytest.mark.parametrize("rate", [8000, 16000])
def test_f_trace_clock_resources_and_sample_rate_are_explicit(rate):
    out = scorer.score([record(sample_rate=rate, timing={"speech_onset_monotonic_ns": 1000000,
        "first_partial_monotonic_ns": 3000000, "final_monotonic_ns": 7000000},
        resources={"peak_rss_bytes": 1000, "cpu_time_ms": 3})])["samples"][0]
    assert out["sample_rate"] == rate and out["first_partial_latency_ms"] == 2
    assert out["final_latency_ms"] == 6 and out["resources"]["peak_rss_bytes"] == 1000


def test_f_malformed_clock_and_duplicate_ids_rejected():
    with pytest.raises(ValueError, match="monotonic"):
        scorer.score([record(timing={"speech_onset_monotonic_ns": 5, "final_monotonic_ns": 4})])
    with pytest.raises(ValueError, match="duplicate"):
        scorer.score([record(), record()])


def test_f_overlapping_reference_speakers_and_missed_time():
    ref = [{"start_ms": 0, "end_ms": 1000, "speaker": s} for s in ("P", "Q")]
    out = scorer.score([record(reference_turns=ref)])["samples"][0]
    assert out["der"] == .5 and out["overlap_scored"] is True
