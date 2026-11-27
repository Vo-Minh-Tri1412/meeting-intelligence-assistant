"""Score a frozen ML router on synthetic, rubric-labeled live windows."""

import argparse
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

from meeting_intelligence.ml.config import TrainConfig
from meeting_intelligence.ml.data import RouterSample, file_sha256, read_samples

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATASET = Path(__file__).with_name("vi_live_windows_20261127.jsonl")
ROUTES = ("non", "fast", "deep")
CALL_LABELS = ("non", "call")


def expected_route(row: RouterSample, input_policy: str, *, call_only: bool = False) -> str:
    if (row.split != "test" or row.reviewed or row.annotation.get("origin") != "synthetic"
            or row.annotation.get("input_policy") != input_policy or not row.label_reason.strip()):
        raise ValueError(f"Invalid diagnostic provenance or input policy: {row.sample_id}")
    if row.call_llm == 0:
        return "non"
    if row.call_llm == 1 and call_only:
        return "call"
    if row.call_llm == 1 and row.needs_deep is not None:
        return "deep" if row.needs_deep else "fast"
    raise ValueError(f"Missing reference route: {row.sample_id}")


def check_overlap(rows: list[RouterSample], config: TrainConfig, dataset: Path) -> dict:
    fingerprints = {row.fingerprint for row in rows}
    groups = {row.group_id for row in rows}
    if len(fingerprints) != len(rows) or len({row.sample_id for row in rows}) != len(rows):
        raise ValueError("Duplicate diagnostic inputs or IDs")
    directories = {
        Path(config.data_dir), Path("data/processed/intelligence/router_v1"),
        Path("data/processed/intelligence/router_live_window_v1"),
    }
    paths = {
        ROOT / directory / f"{split}.jsonl"
        for directory in directories for split in ("train", "validation", "test")
    }
    paths.update(DEFAULT_DATASET.parent.glob("vi_*windows_*.jsonl"))
    checked, missing = {}, []
    for full_path in sorted(paths):
        if full_path.resolve() == dataset.resolve():
            continue
        name = full_path.relative_to(ROOT).as_posix()
        if not full_path.is_file():
            missing.append(name)
            continue
        earlier = read_samples(full_path)
        if any(row.fingerprint in fingerprints or row.group_id in groups for row in earlier):
            raise ValueError(f"Diagnostic overlaps historical split: {name}")
        checked[name] = len(earlier)
    return {"checked_rows_by_file": checked, "missing_files": missing}


def score(bundle: Path, dataset: Path, *, call_only: bool = False) -> dict:
    config = TrainConfig.model_validate_json((bundle / "config.json").read_bytes())
    dataset_sha = file_sha256(dataset)
    manifest_sha = file_sha256(bundle / "manifest.json")
    rows = read_samples(dataset)
    expected = [expected_route(row, config.input_policy, call_only=call_only) for row in rows]
    overlap = check_overlap(rows, config, dataset)
    requests = [
        {"id": index, "text": row.text, "context": row.context, "draft_context": row.draft_context}
        for index, row in enumerate(rows, start=1)
    ]
    worker = subprocess.run(
        [sys.executable, "-m", "meeting_intelligence.ml.worker", str(bundle.resolve())],
        input="".join(json.dumps(request) + "\n" for request in requests),
        encoding="utf-8", capture_output=True, cwd=ROOT, timeout=120,
    )
    if worker.returncode:
        raise RuntimeError(f"Router worker exited {worker.returncode}: {worker.stderr.strip()}")
    ready, *outputs = [json.loads(line) for line in worker.stdout.splitlines()]
    if ready.get("ready") is not True or ready.get("version") != manifest_sha[:12]:
        raise RuntimeError("Router worker did not load the expected bundle")
    if len(outputs) != len(rows) or file_sha256(dataset) != dataset_sha:
        raise RuntimeError("Router output count mismatch or dataset changed during scoring")

    labels = CALL_LABELS if call_only else ROUTES
    confusion = {label: dict.fromkeys((*labels, "unavailable"), 0) for label in labels}
    cases = []
    call_correct = 0
    for request, response, row, reference in zip(requests, outputs, rows, expected, strict=True):
        if response.get("id") != request["id"]:
            raise RuntimeError(f"Router worker response ID mismatch for {row.sample_id}")
        decision = response.get("decision", "unavailable")
        reason = response.get("reason") or response.get("error")
        if decision not in ROUTES and (decision != "unavailable" or not reason):
            raise RuntimeError(f"Invalid worker output for {row.sample_id}")
        prediction = "call" if call_only and decision in ("fast", "deep") else decision
        confusion[reference][prediction] += 1
        call_correct += decision in ROUTES and ((decision == "non") == (reference == "non"))
        cases.append({
            "sample_id": row.sample_id, "expected": reference, "predicted": prediction,
            "correct": prediction == reference, "worker_reason": reason,
        })
        if call_only:
            cases[-1]["predicted_route"] = decision

    counts = Counter(expected)
    correct = sum(confusion[label][label] for label in labels)
    per_class = {}
    for route in labels:
        true_positive = confusion[route][route]
        predicted = sum(confusion[reference][route] for reference in labels)
        per_class[route] = {
            "support": counts[route], "correct": true_positive, "predicted": predicted,
            "precision": true_positive / predicted if predicted else 0.0,
            "recall": true_positive / counts[route] if counts[route] else 0.0,
            "f1": 2 * true_positive / max(1, counts[route] + predicted),
        }

    return {
        "evaluation": "synthetic_rubric_diagnostic", "scoring": "call_only" if call_only else "route",
        "input_policy": config.input_policy,
        "bundle": str(bundle), "manifest_sha256": manifest_sha, "router_version": ready["version"],
        "worker_qualified": ready["qualified"], "bundle_effort_profile": config.effort_profile,
        "thresholds": {"call": config.call_threshold, "deep": config.deep_threshold},
        "dataset": str(dataset), "dataset_sha256": dataset_sha, "overlap_check": overlap,
        "samples": len(rows), "groups": len({row.group_id for row in rows}),
        "samples_with_context": sum(bool(row.context) for row in rows),
        "samples_with_draft_context": sum(bool(row.draft_context) for row in rows),
        "metrics": {
            "accuracy": correct / len(rows), "correct": correct,
            "call_accuracy": call_correct / len(rows), "call_correct": call_correct,
            "false_calls": sum(confusion["non"][label] for label in labels if label != "non"),
            "missed_calls": sum(confusion[label]["non"] for label in labels if label != "non"),
            "unavailable": sum(counts["unavailable"] for counts in confusion.values()),
            "macro_f1": sum(result["f1"] for result in per_class.values()) / len(labels),
            "per_class": per_class, "confusion_matrix": confusion,
        },
        "cases": cases,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--call-only", action="store_true", help="Score fast and deep as a single call class")
    args = parser.parse_args()
    if args.report.exists():
        parser.error("Choose a new report path")
    report = score(args.bundle, args.dataset, call_only=args.call_only)
    with args.report.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(json.dumps(report["metrics"], indent=2))


if __name__ == "__main__":
    main()
