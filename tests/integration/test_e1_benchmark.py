"""Synthetic metrics/fixture tests only. These do not validate real ASR accuracy."""

import hashlib
import importlib.metadata
import json

import numpy as np
import pytest

from scripts.e1_benchmark import run as worker
from scripts.e1_benchmark.metrics import aggregate, edits, normalize, score
from scripts.e1_benchmark.prepare import exclusion_reasons, review_identity, stratum


@pytest.mark.parametrize("ref,hyp,expected", [
    (["a"], ["a"], (0, 0, 0)), (["a"], ["b"], (1, 0, 0)),
    (["a", "b"], ["a"], (0, 1, 0)), (["a"], ["a", "b"], (0, 0, 1)),
    ([], ["a"], (0, 0, 1)), (["a"], [], (0, 1, 0)), ([], [], (0, 0, 0)),
])
def test_edit_counts(ref, hyp, expected):
    measured = edits(ref, hyp)
    assert (measured["S"], measured["D"], measured["I"]) == expected
    assert measured["rate"] is None if not ref else measured["rate"] == sum(expected)/len(ref)


def test_vietnamese_views_punctuation_case_unicode_whitespace():
    assert normalize("  XIN\nCHA\u0300O, bạn! ") == "xin chào bạn"
    assert score("CHÀO, bạn!", "chào bạn", "normalized")["wer"]["errors"] == 0
    assert score("CHÀO, bạn!", "chào bạn", "strict")["wer"]["errors"] > 0
    assert score("má", "ma", "normalized")["cer"]["errors"] == 1
    assert normalize("mà") != normalize("má")
    assert normalize("x-y") == "x y"


def test_corpus_aggregate_is_not_mean_sample_wer_and_long_outputs():
    a = score("a", "x", "normalized")
    b = score("a b c d e f g h i j", "a b c d e f g h i x", "normalized")
    assert aggregate([a, b])["wer"]["rate"] == 2/11
    assert aggregate([a, b]) == aggregate([b, a])
    assert edits(["từ"], ["từ"]*1001)["I"] == 1000
    with pytest.raises(ValueError, match="bounded"):
        edits([1]*3000, [1]*3000)


@pytest.mark.parametrize("row,reason", [
    ({"decision": "QUARANTINED"}, "D1_QUARANTINED"),
    ({"decision": "EXCLUDED"}, "D1_EXCLUDED"),
    ({"decision": "CONDITIONALLY_USABLE", "audio": {"peak": 0}}, "D1_ZERO_SIGNAL"),
    ({"decision": "CONDITIONALLY_USABLE", "warnings": ["PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS"]}, "PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS"),
    ({"decision": "CONDITIONALLY_USABLE", "warnings": ["SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES"]}, "SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES"),
])
def test_d1_exclusion_policy(row, reason):
    assert reason in exclusion_reasons(row)


def test_review_other_is_not_a_reference_and_stale_match_rejected():
    live = {"audio_error": None, "audio_sha256": "a", "reference_hash": "r", "context_hash": "c",
            "references": [{"key": "k", "text_sha256": "t", "text": "xin chào"}]}
    review = {"verdict": "MATCH", "source_audio_sha256": "a", "reference_hash": "r", "context_hash": "c",
              "selected_reference_key": "k", "selected_reference_sha256": "t"}
    assert review_identity(review, live)[0] == []
    assert "STALE_REFERENCE_OR_CONTEXT" in review_identity({**review, "context_hash": "old"}, live)[0]
    assert review_identity({**review, "verdict": "OTHER", "custom_response": "xin chào"}, live)[0]
    assert review_identity({**review, "verdict": "UNCERTAIN"}, live)[0]


def test_stratum_uses_observed_metadata():
    row = {"id": "data:FPTOpenSpeechData_Set002_clip.mp3", "audio": {"duration_s": 9, "sample_rate": 48000}, "warnings": []}
    assert stratum(row, "a b") == "Set002|long_ge5|48000|no_indicator|ref_le5"


def test_fixture_checkpoint_resume_is_idempotent_and_input_tamper_is_explicit(tmp_path, monkeypatch):
    class FixtureMemory:
        def __init__(self):
            import threading
            self.stop = threading.Event()

        def values(self):
            return {"fixture_only": True}

    class FixtureBackend:
        def close(self):
            pass

    calls = []
    monkeypatch.setattr(worker, "Memory", FixtureMemory)
    monkeypatch.setattr(worker, "load_backend", lambda *args: (FixtureBackend(), "FIXTURE_NOT_ASR"))
    monkeypatch.setattr(worker, "model_assets", lambda *args: [])
    monkeypatch.setattr(worker, "recognize", lambda b, m, a, i: calls.append(i) or "fixture transcript")
    monkeypatch.setattr(importlib.metadata, "version", lambda pkg: "FIXTURE")
    audio = np.zeros(100, dtype=np.float32)
    np.save(tmp_path/"audio.npy", audio)
    row = {"uid": "fixture", "sample_id": "fixture", "source_audio_sha256": "s",
           "prepared_sha256": hashlib.sha256(audio.astype("<f4").tobytes()).hexdigest(),
           "reference_sha256": "r", "tier": "B", "category": "FIXTURE", "stratum": "fixture",
           "prepared_path": "audio.npy", "prepared_file_sha256": worker.sha(tmp_path/"audio.npy")}
    (tmp_path/"manifest.jsonl").write_text(json.dumps(row)+"\n")
    config = tmp_path/"config.json"
    config.write_text(json.dumps({"output": str(tmp_path), "threads": 1}))
    worker.run(config, "S01")
    worker.run(config, "S01")
    assert calls == [0]
    assert len((tmp_path/"S01_predictions.jsonl").read_text().splitlines()) == 1
    readiness = json.loads((tmp_path/"S01_readiness.json").read_text())
    assert readiness["resumed"] == 1
    with (tmp_path/"manifest.jsonl").open("a") as handle:
        handle.write(json.dumps({**row, "uid": "changed"})+"\n")
    with pytest.raises(RuntimeError, match="signature"):
        worker.run(config, "S01")


def test_fixture_summary_keeps_tiers_separate_and_reports_missing_model(tmp_path):
    import sqlite3

    from scripts.e1_benchmark.summarize import summarize

    rows = []
    db = sqlite3.connect(tmp_path/"fixture_results.sqlite")
    db.execute("CREATE TABLE predictions(uid TEXT PRIMARY KEY,record TEXT)")
    for index, tier in enumerate(("A", "B", "C")):
        uid = str(index)
        row = {"uid": uid, "sample_id": "fixture:"+uid, "tier": tier, "category": "FIXTURE",
               "stratum": "fixture", "scorable": tier != "C", "reference": "xin chào",
               "reference_sha256": "fixture", "reference_provenance": {}, "duration_s": 1.,
               "preprocessing": {"zero_signal": tier == "C"}, "d1_warnings": [], "pilot_source_group": None}
        rows.append(row)
        record = {"uid": uid, "status": "SUCCESS", "raw_transcript": "xin chào" if tier == "A" else "xin",
                  "inference_s": 1., "rtf": 1., "resources": {"sampled_process_peak_rss_bytes": 1}}
        db.execute("INSERT INTO predictions VALUES(?,?)", (uid, json.dumps(record)))
    db.commit()
    db.close()
    (tmp_path/"manifest.jsonl").write_text("\n".join(json.dumps(r) for r in rows)+"\n")
    config = tmp_path/"config.json"
    config.write_text(json.dumps({"output": str(tmp_path), "seed": 19, "modes": ["fixture", "fixture_unavailable"]}))
    (tmp_path/"fixture_readiness.json").write_text(json.dumps({"load_s": 1}))
    (tmp_path/"fixture_first_completion_readiness.json").write_text(json.dumps({"load_s": 123}))
    summarize(config)
    report = json.loads((tmp_path/"aggregate.json").read_text())
    assert next(r for r in report if r["model"] == "fixture" and r["tier"] == "A")["metrics"]["normalized"]["wer"]["rate"] == 0
    assert next(r for r in report if r["model"] == "fixture" and r["tier"] == "B")["metrics"]["normalized"]["wer"]["rate"] == .5
    assert all(r["tier"] != "C" for r in report)
    assert all(r["scored_samples"] == 0 for r in report if r["model"] == "fixture_unavailable")
    assert all(r["model_load_s"] == 123 for r in report if r["model"] == "fixture")
    errors = json.loads((tmp_path/"error_analysis.json").read_text(encoding="utf-8"))
    assert next(r for r in errors["common_word_edits"] if r["tier"] == "B")["by_operation"]["D"] == [[["D", "chào", ""], 1]]
    zero = json.loads((tmp_path/"zero_signal_examples.json").read_text(encoding="utf-8"))
    assert len(zero) == 1 and zero[0]["uid"] == "2" and zero[0]["raw_transcript"] == "xin"
    assert json.loads((tmp_path/"final_readiness.json").read_text(encoding="utf-8"))["decision"] == "PARTIAL PASS"
    config.write_text(json.dumps({"output": str(tmp_path), "seed": 19, "modes": ["fixture_unavailable"]}))
    summarize(config)
    assert json.loads((tmp_path/"final_readiness.json").read_text(encoding="utf-8"))["decision"] == "BLOCKED — NO REAL INFERENCE"


def test_sensitivity_selection_does_not_use_outcomes_or_order():
    from scripts.e1_benchmark.summarize import unique_reference_ids

    manifest = {uid: {"tier": "B", "scorable": True, "reference": text}
                for uid, text in (("a", "Xin chào!"), ("b", "xin chào"), ("c", "khác"))}
    selected, policy = unique_reference_ids(manifest, 17)
    assert selected == unique_reference_ids(dict(reversed(list(manifest.items()))), 17)[0]
    assert len(selected) == 2 and "c" in selected
    assert policy["repeated_reference_groups"] == 1
