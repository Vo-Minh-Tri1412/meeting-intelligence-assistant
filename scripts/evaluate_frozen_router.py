"""Score an existing development bundle once on a newly locked, reviewed holdout."""

import argparse
import json
import shutil
import tomllib
from collections import Counter
from pathlib import Path

import torch

from meeting_intelligence.ml.data import (
    file_sha256,
    read_locked_test,
    read_manifest,
    read_samples,
    validate_splits,
)
from meeting_intelligence.ml.metrics import acceptance_report, router_metrics
from meeting_intelligence.ml.model import masked_router_loss
from meeting_intelligence.ml.source_policy import approved_training_sources
from meeting_intelligence.ml.vi_real_holdout import BATCH, SOURCE, verify_real_test
from meeting_intelligence.ml.worker import load_router

ROOT = Path(__file__).resolve().parents[1]


def evaluate(bundle: Path, locked_test: Path) -> dict:
    test, _, test_sha = read_locked_test(locked_test)
    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("acceptance", {}).get("reason") != "independent_test_pending":
        raise ValueError("Expected a frozen development bundle awaiting its first independent test")
    router = load_router(bundle)
    config = router.config
    data = ROOT / config.data_dir
    prepared = read_manifest(data, development=True)
    if manifest.get("fit_files") != {f"{part}.jsonl": prepared["files"][f"{part}.jsonl"]
                                     for part in ("train", "validation")}:
        raise ValueError("Development data has changed since the bundle was frozen")

    profile = [config.fast_model, config.deep_model, config.prompt_version]
    counts = Counter()
    for row in test:
        if (not row.reviewed or row.annotation.get("origin") != "human"
                or row.annotation.get("input_policy") != config.input_policy
                or (row.needs_deep is not None and row.annotation.get("effort_profile") != profile)):
            raise ValueError("Test provenance, input policy or model pair does not match the frozen bundle")
        counts[(row.call_llm, row.needs_deep)] += 1
    if len(test) < 60 or len({row.group_id for row in test}) < 12 or any(
        counts[label] < 15 for label in ((0, None), (1, 0), (1, 1))
    ):
        raise ValueError("Insufficient independent test coverage")

    development = [row for part in ("train", "validation") for row in read_samples(data / f"{part}.jsonl")]
    earlier = list(development)
    for folder in ("router_v1", "router_live_window_v1"):
        for part in ("train", "validation", "test"):
            path = ROOT / "data/processed/intelligence" / folder / f"{part}.jsonl"
            if path.is_file():
                earlier.extend(read_samples(path))
    if ({row.group_id for row in test} & {row.group_id for row in earlier}
            or {row.fingerprint for row in test} & {row.fingerprint for row in earlier}):
        raise ValueError("Holdout overlaps an earlier train, validation or test split")
    source_sha = verify_real_test(ROOT, test)
    registry = tomllib.loads((ROOT / "configs/datasets.toml").read_text(encoding="utf-8"))["datasets"]
    validate_splits(development + test, approved_training_sources(ROOT, registry) | {SOURCE})

    call = [row.call_llm for row in test]
    deep = [row.needs_deep for row in test]
    features = torch.from_numpy(router.encoder.transform(test).toarray())
    targets = torch.tensor([(c, d or 0) for c, d in zip(call, deep, strict=True)], dtype=torch.float32)
    eligible = torch.tensor([value is not None for value in deep])
    with torch.inference_mode():
        logits = router.model(features)
        probabilities = logits.sigmoid()
        loss = masked_router_loss(logits, targets, eligible, config.effort_loss_weight).item()
    scores = {"loss": loss, "call": (call, probabilities[:, 0].tolist()),
              "deep": (deep, probabilities[:, 1].tolist())}
    metrics = {**manifest["metrics"], "test": router_metrics(scores, config.call_threshold, config.deep_threshold)}
    return {"bundle_manifest_sha256": file_sha256(bundle / "manifest.json"), "test_sha256": test_sha,
            "independent_real_vi_source_sha256": source_sha, "independent_test_batch_id": BATCH,
            "metrics": metrics, "acceptance": acceptance_report(config.input_policy, test, metrics)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--locked-test", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--qualified-output", type=Path)
    args = parser.parse_args()
    if args.report.exists():
        parser.error("An independent evaluation report already exists at this path")
    output = args.qualified_output.resolve() if args.qualified_output else None
    if output is not None and (not output.is_relative_to(ROOT / "artifacts/intelligence") or output.exists()):
        parser.error("Qualified output must be a new folder under artifacts/intelligence")
    torch.set_num_threads(1)
    report = evaluate(args.bundle, args.locked_test)
    with args.report.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2)
        stream.write("\n")
    print(json.dumps(report["acceptance"], indent=2))
    if output is not None and report["acceptance"]["passed"]:
        output.mkdir(parents=True, exist_ok=False)
        for name in ("weights.pt", "features.joblib", "config.json"):
            shutil.copy2(args.bundle / name, output / name)
        manifest = json.loads((args.bundle / "manifest.json").read_text(encoding="utf-8"))
        manifest.update(metrics=report["metrics"], acceptance=report["acceptance"],
                        independent_test_sha256=report["test_sha256"],
                        independent_real_vi_source_sha256=report["independent_real_vi_source_sha256"],
                        independent_test_batch_id=report["independent_test_batch_id"],
                        development_bundle_sha256=report["bundle_manifest_sha256"])
        (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
