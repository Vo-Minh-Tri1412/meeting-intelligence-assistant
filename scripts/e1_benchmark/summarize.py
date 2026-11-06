"""Aggregate genuine predictions; never pool provisional and reviewed references."""

import argparse
import collections
import hashlib
import itertools
import json
import sqlite3
from pathlib import Path

import numpy as np

from .metrics import aggregate, normalize, score
from .prepare import write_json


def unique_reference_ids(manifest, seed):
    """Outcome-blind sensitivity subset; primary scores and manifest stay intact."""
    groups = collections.defaultdict(list)
    for uid, row in manifest.items():
        if row["tier"] == "B" and row["scorable"]:
            groups[normalize(row["reference"])].append(uid)
    def rank(uid):
        return hashlib.sha256(f"{seed}:{uid}".encode()).hexdigest()

    return sorted(min(ids, key=rank) for ids in groups.values()), {
        "unique_normalized_references": len(groups),
        "repeated_reference_groups": sum(len(ids) > 1 for ids in groups.values()),
        "largest_group": max(map(len, groups.values()), default=0),
        "policy": "one UID per normalized reference, minimum SHA256(seed:UID); predictions/errors never used for selection",
        "limit": "Reference-text uniqueness does not prove independent speakers, sessions, or acoustic content",
    }


def bootstrap(scores, seed, repeats=1000):
    if not scores:
        return {"wer_95": None, "cer_95": None}
    rng = np.random.default_rng(seed)
    data = np.asarray([[r["wer"]["errors"], r["wer"]["N"], r["cer"]["errors"], r["cer"]["N"]] for r in scores])
    estimates = []
    for _ in range(repeats):
        total = data[rng.integers(0, len(data), len(data))].sum(axis=0)
        estimates.append([total[0]/total[1] if total[1] else np.nan,
                          total[2]/total[3] if total[3] else np.nan])
    interval = np.nanpercentile(np.asarray(estimates), [2.5, 97.5], axis=0)
    return {"wer_95": interval[:, 0].tolist(), "cer_95": interval[:, 1].tolist(),
            "method": "1000 seeded clip bootstrap draws; conditional on selected clips/reference validity; speaker independence unverified"}


def summarize(config_path):
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    out = Path(cfg["output"])
    manifest = {r["uid"]: r for r in (json.loads(line) for line in (out/"manifest.jsonl").open(encoding="utf-8"))}
    all_models, reports, score_rows, failures, special = {}, [], [], [], []
    common_errors = collections.defaultdict(collections.Counter)
    readiness = {}
    sensitivity_ids, sensitivity_policy = unique_reference_ids(manifest, cfg["seed"])
    sensitivity = []
    for model in cfg["modes"]:
        path = out/(model+"_results.sqlite")
        status_path = out/(model+"_readiness.json")
        first_completion = out/(model+"_first_completion_readiness.json")
        if first_completion.exists():
            status_path = first_completion
        readiness[model] = json.loads(status_path.read_text(encoding="utf-8")) if status_path.exists() else {"status": "NO_RUN"}
        if path.exists():
            db = sqlite3.connect("file:"+path.as_posix()+"?mode=ro", uri=True)
            predictions = {r["uid"]: r for (raw,) in db.execute("SELECT record FROM predictions") for r in [json.loads(raw)]}
            db.close()
        else:
            predictions = {}
        all_models[model] = predictions
        scored = {}
        for uid, sample in manifest.items():
            prediction = predictions.get(uid)
            if prediction is None or prediction["status"] != "SUCCESS":
                failures.append({"model": model, "uid": uid, "sample_id": sample["sample_id"],
                                 "status": "NOT_RUN" if prediction is None else "INFERENCE_FAILURE",
                                 "tier": sample["tier"], "error": prediction.get("error") if prediction else "no checkpoint row"})
                continue
            if not sample["scorable"]:
                special.append({"model": model, "sample_id": sample["sample_id"], "category": sample["category"],
                                "uid": uid, "source_audio_sha256": sample.get("source_audio_sha256"),
                                "prepared_sha256": sample.get("prepared_sha256"),
                                "raw_transcript": prediction["raw_transcript"],
                                "pilot_source_group": sample["pilot_source_group"],
                                "zero_signal": sample["preprocessing"]["zero_signal"],
                                "nonempty_output": bool(prediction["raw_transcript"].strip()),
                                "output_characters": len(prediction["raw_transcript"]),
                                "d1_warnings": sample["d1_warnings"], "inference_s": prediction["inference_s"]})
                continue
            try:
                measured = {view: score(sample["reference"], prediction["raw_transcript"], view) for view in ("strict", "normalized")}
                scored[uid] = measured
                score_rows.append({"model": model, "uid": uid, "sample_id": sample["sample_id"],
                    "reference_sha256": sample["reference_sha256"], "tier": sample["tier"], "category": sample["category"],
                    "stratum": sample["stratum"], **measured})
                common_errors[(model, sample["tier"])].update(tuple(op) for op in measured["normalized"]["wer"]["operations"])
            except Exception as exc:
                failures.append({"model": model, "uid": uid, "sample_id": sample["sample_id"], "tier": sample["tier"],
                                 "status": "SCORING_FAILURE", "error": str(exc)})
        for tier, category in sorted({(r["tier"], r["category"]) for r in manifest.values() if r["scorable"]}):
            expected = [uid for uid, r in manifest.items() if r["tier"] == tier and r["category"] == category]
            completed = [uid for uid in expected if uid in scored]
            measures = {}
            for view in ("strict", "normalized"):
                values = [scored[uid][view] for uid in completed]
                measures[view] = {**aggregate(values), "uncertainty": bootstrap(values, cfg["seed"])}
            inference = [predictions[uid]["inference_s"] for uid in completed]
            duration = sum(manifest[uid]["duration_s"] for uid in completed)
            rtfs = [predictions[uid]["rtf"] for uid in completed]
            report = {"model": model, "tier": tier, "category": category, "expected_samples": len(expected),
                      "scored_samples": len(completed), "not_scored": len(expected)-len(completed),
                      "failure_or_not_run_rate": (len(expected)-len(completed))/len(expected),
                      "metrics": measures, "audio_duration_s": duration, "inference_s": sum(inference),
                      "corpus_rtf": sum(inference)/duration if duration else None,
                      "audio_seconds_per_inference_second": duration/sum(inference) if sum(inference) else None,
                      "latency_distribution_s": dict(zip(["p50", "p95", "max"], np.percentile(inference, [50, 95, 100]).tolist())) if inference else {},
                      "rtf_distribution": dict(zip(["p50", "p95", "max"], np.percentile(rtfs, [50, 95, 100]).tolist())) if rtfs else {},
                      "model_load_s": readiness[model].get("load_s"),
                      "peak_ram_bytes": max((predictions[uid]["resources"].get("windows_lifetime_peak_wset_bytes") or
                                             predictions[uid]["resources"]["sampled_process_peak_rss_bytes"] for uid in predictions), default=None),
                      "vram_bytes": None, "gpu": "NOT_USED_CPU; CUDA_DEVICES=0",
                      "d2_overlap_scored": sum("review" in manifest[uid]["reference_provenance"] for uid in completed),
                      "per_sample_normalized_wer_distribution": dict(zip(["p50", "p95", "max"], np.percentile(
                          [scored[uid]["normalized"]["wer"]["rate"] for uid in completed], [50, 95, 100]).tolist())) if completed else {}}
            reports.append(report)
        retained = [uid for uid in sensitivity_ids if uid in scored]
        sensitivity.append({"model": model, "expected_samples": len(sensitivity_ids), "scored_samples": len(retained),
                            "normalized": aggregate([scored[uid]["normalized"] for uid in retained]),
                            "strict": aggregate([scored[uid]["strict"] for uid in retained])})
    strata = []
    for key, group in itertools.groupby(sorted(score_rows, key=lambda r: (r["model"], r["tier"], r["category"], r["stratum"])),
                                       key=lambda r: (r["model"], r["tier"], r["category"], r["stratum"])):
        rows = list(group)
        strata.append({"model": key[0], "tier": key[1], "category": key[2], "stratum": key[3], "samples": len(rows),
                       "normalized": aggregate([r["normalized"] for r in rows]), "strict": aggregate([r["strict"] for r in rows])})
    comparisons = []
    for left, right in itertools.combinations(cfg["modes"], 2):
        for tier in ("A", "B"):
            ids = sorted(uid for uid, r in manifest.items() if r["tier"] == tier and r["scorable"]
                         and all_models[left].get(uid, {}).get("status") == "SUCCESS"
                         and all_models[right].get(uid, {}).get("status") == "SUCCESS")
            comparisons.append({"left": left, "right": right, "tier": tier, "common_samples": len(ids),
                                "different_normalized_outputs": sum(normalize(all_models[left][uid]["raw_transcript"]) !=
                                                                     normalize(all_models[right][uid]["raw_transcript"]) for uid in ids)})
    examples = []
    for model in cfg["modes"]:
        rows = sorted([r for r in score_rows if r["model"] == model and r["tier"] == "B"],
                      key=lambda r: (-r["normalized"]["wer"]["rate"], r["sample_id"]))[:8]
        examples += [{"model": model, "sample_id": r["sample_id"], "reference_sha256": r["reference_sha256"],
                      "normalized_wer": r["normalized"]["wer"]["rate"],
                      "first_edit_operations": r["normalized"]["wer"]["operations"][:5]} for r in rows]
    for filename, values in (("scores.jsonl", score_rows), ("failures.jsonl", failures), ("special_diagnostics.jsonl", special)):
        with (out/filename).open("w", encoding="utf-8") as handle:
            for row in values:
                handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True)+"\n")
    write_json(out/"aggregate.json", reports)
    write_json(out/"strata.json", strata)
    write_json(out/"model_differences.json", comparisons)
    write_json(out/"unique_reference_sensitivity.json", {"policy": sensitivity_policy,
               "retained_uids": sensitivity_ids, "results": sensitivity})
    write_json(out/"zero_signal_examples.json", [row for row in special if row["zero_signal"]])
    write_json(out/"error_analysis.json", {"common_word_edits": [{"model": key[0], "tier": key[1], "edits": counter.most_common(20),
                     "by_operation": {kind: collections.Counter({op: count for op, count in counter.items() if op[0] == kind}).most_common(10)
                                      for kind in ("S", "D", "I")}}
                     for key, counter in sorted(common_errors.items())], "examples": examples})
    complete_models = [model for model, predictions in all_models.items()
                       if all(predictions.get(uid, {}).get("status") == "SUCCESS" for uid in manifest)]
    primary_count = sum(row["tier"] == "B" and row["scorable"] for row in manifest.values())
    has_success = any(row.get("status") == "SUCCESS" for rows in all_models.values() for row in rows.values())
    decision = ("PASS WITH LIMITATIONS" if len(complete_models) == 3 and not failures and primary_count >= 1000
                else "PARTIAL PASS" if has_success else "BLOCKED — NO REAL INFERENCE")
    write_json(out/"final_readiness.json", {"decision": decision, "completed_models": complete_models,
        "models": readiness, "prediction_counts": {m: len(r) for m, r in all_models.items()},
        "scored_rows": len(score_rows), "failure_or_missing_rows": len(failures),
        "d2_overlap_evaluated": len({r["sample_id"] for r in manifest.values() if "review" in r["reference_provenance"]}),
        "limits": ["FPT provisional references", "S01/S02 corpus training exposure; local file membership unknown",
                   "No speaker/session independence; bootstrap is conditional", "No real meeting/DER/onset-latency claim",
                   "License review remains separate", "Pilot excluded from scoring when D1 quarantined"]})
    print(json.dumps({"prediction_counts": {m: len(r) for m, r in all_models.items()}, "score_rows": len(score_rows),
                      "failures_or_missing": len(failures)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    summarize(parser.parse_args().config)
