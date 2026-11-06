"""Read-only preservation checks against this campaign's actual starting state."""

import argparse
import hashlib
import json
import sqlite3
import subprocess
from pathlib import Path

from apps.dataset_review.catalog import Catalog, jsonl
from scripts.e1_benchmark.prepare import write_json
from scripts.e1_benchmark.run import sha


def verify(output):
    out = Path(output).resolve()
    baseline = json.loads((out/"baseline.json").read_text(encoding="utf-8"))
    changed = {}
    for key in ("main_hashes", "prior_e1_hashes"):
        changed[key] = [p for p, expected in baseline[key].items() if not Path(p).is_file() or sha(p) != expected]
    external = Path(baseline["external_root"])
    changed["external_source"] = [p for p, expected in baseline["external_code_hashes"].items() if sha(external/p) != expected]
    e1 = Path(baseline["e1"])
    assets = []
    for model in ("S01", "S02", "PhoWhisper"):
        assets.extend(json.loads((e1/(model+"_first_completion_readiness.json")).read_text(encoding="utf-8"))["assets"])
    assets.extend({"path": r["source"], "sha256": r["source_sha256"]} for r in
                  json.loads((e1/"phowhisper_local_view_provenance.json").read_text(encoding="utf-8")))
    changed["model_assets"] = [r["path"] for r in assets if sha(r["path"]) != r["sha256"]]
    cases = list(jsonl(out/"cases.jsonl"))
    selected = {r["source_id"]: r["source_audio_sha256"] for r in cases}
    catalog = Catalog("artifacts/dataset_audit/d1/full", "artifacts/dataset_audit/d1/local_roots.json")
    changed["source_audio_and_reference"] = []
    source_count = 0
    speaker_labeled = 0
    for row in jsonl(catalog.audit_dir/"audited_inventory.jsonl"):
        speaker_labeled += row.get("annotations", {}).get("speaker_annotation_available") is True
        if row["id"] in selected or row["id"] == "test_data:transcriptAll.txt":
            catalog.all_rows[row["id"]] = row
            actual = hashlib.sha256(catalog.scoped_read(row["id"])).hexdigest()
            if actual != selected.get(row["id"], row["sha256"]):
                changed["source_audio_and_reference"].append(row["id"])
            source_count += 1
    changed["frozen_inputs"] = [c["case_id"] for c in cases if sha(c["input_path"]) != c["input_file_sha256"]]
    db = sqlite3.connect("file:runtime/dataset_review_d2/reviews.sqlite?mode=ro", uri=True)
    reviews = [json.loads(r[0]) for r in db.execute("SELECT record FROM reviews ORDER BY sample_id")]
    db.close()
    status = subprocess.check_output(["git", "status", "--porcelain=v1"], text=True)
    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    old = [line for line in baseline["git_status"].splitlines() if not line.startswith("??")]
    new = [line for line in status.splitlines() if not line.startswith("??")]
    result = {"changed": changed, "main_files_checked": len(baseline["main_hashes"]),
        "prior_e1_files_checked": len(baseline["prior_e1_hashes"]), "external_files_checked": len(baseline["external_code_hashes"]),
        "model_assets_checked": len(assets), "source_files_checked": source_count,
        "source_files_expected": len(selected)+1, "frozen_inputs_checked": len(cases),
        "speaker_annotation_available_rows": speaker_labeled,
        "reviews_unchanged": reviews == baseline["reviews"], "reviews_count": len(reviews),
        "tracked_status_unchanged": old == new, "branch": git("branch", "--show-current"),
        "head": git("rev-parse", "HEAD"), "merge_head": git("rev-parse", "MERGE_HEAD"),
        "git_status": status, "status_counts": {
            "staged": sum(line[0] not in " ?" for line in status.splitlines()),
            "unstaged": sum(line[1] not in " ?" for line in status.splitlines()),
            "untracked_entries": sum(line.startswith("??") for line in status.splitlines())}}
    result["passed"] = (not any(changed.values()) and result["reviews_unchanged"] and old == new
                        and result["head"] == baseline["head"] and result["merge_head"] == baseline["merge_head"]
                        and source_count == len(selected)+1)
    write_json(out/"protection.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "git_status"}), flush=True)
    if not result["passed"]:
        raise SystemExit("Preservation check failed: report differences; do not revert user work")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    verify(parser.parse_args().output)
