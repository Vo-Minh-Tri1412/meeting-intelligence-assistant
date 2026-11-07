"""Read-only E1 protection checks; writes evidence only inside the E1 output."""

import argparse
import collections
import hashlib
import json
import sqlite3
import subprocess
from pathlib import Path

from apps.dataset_review.catalog import Catalog, jsonl

from .prepare import write_json
from .run import sha


def verify(config_path):
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    out = Path(cfg["output"])
    baseline = json.loads((out/"baseline.json").read_text(encoding="utf-8"))
    changed = [path for path, digest in baseline["hashes"].items()
               if not Path(path).is_file() or sha(path) != digest]
    manifest = list(jsonl(out/"manifest.jsonl"))
    selected = {row["sample_id"]: row for row in manifest}
    catalog = Catalog(cfg["d1_dir"], cfg["roots_config"])
    source_checked, source_changed = 0, []
    for row in jsonl(Path(cfg["d1_dir"])/"audited_inventory.jsonl"):
        if row["id"] in selected or row["id"] == "test_data:transcriptAll.txt":
            catalog.all_rows[row["id"]] = row
            digest = hashlib.sha256(catalog.scoped_read(row["id"])).hexdigest()
            expected = selected[row["id"]]["source_audio_sha256"] if row["id"] in selected else row["sha256"]
            source_checked += 1
            if digest != expected:
                source_changed.append(row["id"])
    external = Path(cfg["external_root"])
    external_hashes = json.loads((out/"external_source_hashes.json").read_text(encoding="utf-8"))
    external_changed = [path for path, digest in external_hashes.items() if sha(external/path) != digest]
    assets_checked, assets_changed = 0, []
    prediction_counts, signature_errors = {}, []
    by_uid = {row["uid"]: row for row in manifest}
    for model in cfg["modes"]:
        ready = json.loads((out/(model+"_readiness.json")).read_text(encoding="utf-8"))
        for asset in ready.get("assets", []):
            assets_checked += 1
            if sha(asset["path"]) != asset["sha256"]:
                assets_changed.append(asset["path"])
        expected_signature = hashlib.sha256(json.dumps({"assets": ready["assets"], "config": cfg,
            "mode": ready["mode"], "code": sha(Path(__file__).with_name("run.py")),
            "metrics_code": sha(Path(__file__).with_name("metrics.py")),
            "manifest": sha(out/"manifest.jsonl")}, sort_keys=True).encode()).hexdigest()
        db = sqlite3.connect("file:"+(out/(model+"_results.sqlite")).as_posix()+"?mode=ro", uri=True)
        prediction_counts[model] = db.execute("SELECT COUNT(*) FROM predictions").fetchone()[0]
        if db.execute("SELECT signature FROM metadata").fetchone()[0] != expected_signature or ready["signature"] != expected_signature:
            signature_errors.append(model+": checkpoint/current code signature mismatch")
        for (raw,) in db.execute("SELECT record FROM predictions"):
            prediction = json.loads(raw)
            sample = by_uid.get(prediction["uid"])
            if sample is None or prediction["model_signature"] != expected_signature or any(
                    prediction[key] != sample[key] for key in ("sample_id", "source_audio_sha256", "prepared_sha256", "reference_sha256", "tier")):
                signature_errors.append(model+":"+prediction["uid"])
        db.close()
    prepared_changed = [row["sample_id"] for row in manifest
                        if sha(out/row["prepared_path"]) != row["prepared_file_sha256"]]
    for entry in json.loads((out/"phowhisper_local_view_provenance.json").read_text(encoding="utf-8")):
        assets_checked += 1
        if sha(entry["source"]) != entry["source_sha256"]:
            assets_changed.append(entry["source"])
    db = sqlite3.connect("file:runtime/dataset_review_d2/reviews.sqlite?mode=ro", uri=True)
    reviews = [json.loads(raw) for (raw,) in db.execute("SELECT record FROM reviews ORDER BY sample_id")]
    db.close()
    snapshot = json.loads((out/"d2_records.json").read_text(encoding="utf-8"))
    git_status = subprocess.check_output(["git", "status", "--porcelain=v1"], text=True)
    before_tracked = [line for line in baseline["git_status"].splitlines() if not line.startswith("??")]
    after_tracked = [line for line in git_status.splitlines() if not line.startswith("??")]
    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    result = {
        "baseline_files_checked": len(baseline["hashes"]), "baseline_changed": changed,
        "source_files_checked": source_checked, "expected_source_files": len(manifest)+1,
        "source_changed": source_changed,
        "external_code_files_checked": len(external_hashes), "external_code_changed": external_changed,
        "external_code_snapshot_limit": "Snapshot taken during inference, not a pre-E1 baseline; no external source edits performed",
        "asset_files_checked_including_original_pho": assets_checked, "asset_changed": assets_changed,
        "prediction_counts_checked": prediction_counts, "signature_or_identity_errors": signature_errors,
        "prepared_files_checked": len(manifest), "prepared_changed": prepared_changed,
        "d2_current_records": len(reviews), "d2_snapshot_records": len(snapshot), "d2_records_unchanged": reviews == snapshot,
        "tracked_git_status_unchanged": before_tracked == after_tracked,
        "branch": git("branch", "--show-current"), "head": git("rev-parse", "HEAD"),
        "merge_head": git("rev-parse", "MERGE_HEAD"), "git_status": git_status,
        "status_counts": {"staged": sum(line[0] not in " ?" for line in git_status.splitlines()),
                          "unstaged": sum(line[1] not in " ?" for line in git_status.splitlines()),
                          "untracked_entries": sum(line.startswith("??") for line in git_status.splitlines())},
        "source_unique_hashes": len({row["source_audio_sha256"] for row in manifest}),
        "prepared_unique_hashes": len({row["prepared_sha256"] for row in manifest}),
        "tier_counts": dict(collections.Counter(row["tier"] for row in manifest)),
    }
    result["passed"] = not any((changed, source_changed, external_changed, assets_changed, signature_errors, prepared_changed)) and (
        reviews == snapshot and before_tracked == after_tracked and source_checked == len(manifest)+1)
    write_json(out/"protection_verification.json", result)
    print(json.dumps({key: value for key, value in result.items() if key != "git_status"}), flush=True)
    if not result["passed"]:
        raise SystemExit("Protection verification failed; inspect evidence, do not revert user changes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    verify(parser.parse_args().config)
