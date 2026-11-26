"""Freeze tighter router thresholds using the bundle's reviewed validation split."""

import argparse
import json
import shutil
from pathlib import Path

import torch

from meeting_intelligence.ml.config import ROOT, TrainConfig
from meeting_intelligence.ml.data import RouterSample, file_sha256, read_manifest, read_samples
from meeting_intelligence.ml.metrics import router_metrics
from meeting_intelligence.ml.model import masked_router_loss
from meeting_intelligence.ml.worker import Router, load_router


def split_scores(router: Router, rows: list[RouterSample]) -> dict:
    call = [row.call_llm for row in rows]
    effort = [row.needs_deep for row in rows]
    features = router.encoder.transform(rows)
    if not features.getnnz(axis=1).all():
        raise ValueError("A development input has no features and needs an abstention-aware replay")
    targets = torch.tensor([(c, d or 0) for c, d in zip(call, effort, strict=True)], dtype=torch.float32)
    effort_mask = torch.tensor([value is not None for value in effort])
    with torch.inference_mode():
        logits = router.model(torch.from_numpy(features.toarray()))
        loss = masked_router_loss(logits, targets, effort_mask, router.config.effort_loss_weight).item()
        probabilities = logits.sigmoid().T.tolist()
    return {"loss": loss, "call": (call, probabilities[0]), "deep": (effort, probabilities[1])}


def tighten(
    scores: dict, old_call: float, old_deep: float, *, deep_only: bool,
) -> tuple[float, float, dict, dict]:
    def thresholds(probabilities: list[float], floor: float) -> list[float]:
        points = sorted({floor, 1.0, *(score for score in probabilities if floor < score < 1.0)})
        return [floor, *((left + right) / 2 for left, right in zip(points, points[1:]))]

    before = router_metrics(scores, old_call, old_deep)
    min_call_recall = max(0.90, before["call"]["recall"])
    min_deep_recall = max(0.75, before["deep_end_to_end"]["recall"])
    call_thresholds = [old_call] if deep_only else thresholds(scores["call"][1], old_call)
    deep_thresholds = thresholds(scores["deep"][1], old_deep)
    best = None
    for call in call_thresholds:
        for deep in deep_thresholds:
            result = router_metrics(scores, call, deep)
            if (result["call"]["recall"] < min_call_recall
                    or result["deep_end_to_end"]["recall"] < min_deep_recall
                    or result["call"]["f1"] < 0.80
                    or result["deep_on_known_eligible"]["f1"] < 0.75):
                continue
            rank = (result["call"]["false_calls"], result["deep_end_to_end"]["false_calls"],
                    call, deep)
            if best is None or rank < best[0]:
                best = (rank, call, deep, result)
    if best is None:
        raise ValueError("No tighter thresholds meet the validation recall and F1 requirements")
    _, call, deep, after = best
    return call, deep, before, after


def recalibrate(
    bundle: Path, output: Path, *, deep_only: bool = False, call_threshold: float | None = None,
) -> None:
    if not output.resolve().is_relative_to(ROOT / "artifacts/intelligence") or output.exists():
        raise ValueError("Choose a new output directory under artifacts/intelligence")
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    router = load_router(bundle)
    config = router.config
    if config.input_policy != "live-window-v1" or manifest.get("acceptance", {}).get("reason") != (
        "independent_test_pending"
    ):
        raise ValueError("Expected a frozen live-window development bundle")
    data = ROOT / config.data_dir
    prepared = read_manifest(data, development=True)
    fit_files = {f"{name}.jsonl": prepared["files"][f"{name}.jsonl"] for name in ("train", "validation")}
    if manifest.get("fit_files") != fit_files:
        raise ValueError("Development split hashes differ from the frozen bundle")

    validation = read_samples(data / "validation.jsonl")
    if any(row.split != "validation" or not row.reviewed or row.call_llm is None
           or row.annotation.get("origin") != "human"
           or row.annotation.get("input_policy") != config.input_policy
           or (row.needs_deep is not None and row.annotation.get("effort_profile") != config.effort_profile)
           for row in validation):
        raise ValueError("Validation labels must match the bundle's input and effort profiles")
    old = {"call": config.call_threshold, "deep": config.deep_threshold}
    scores = split_scores(router, validation)
    if call_threshold is not None:
        if deep_only or not old["call"] < call_threshold < 1:
            raise ValueError("An explicit call threshold must be above the current threshold and below 1")
        if {row.call_llm for row in validation} != {0, 1}:
            raise ValueError("Validation must cover both call decisions")
        call, deep = call_threshold, old["deep"]
        before = router_metrics(scores, old["call"], deep)
        after = router_metrics(scores, call, deep)
        if after["call"]["missed_calls"] > before["call"]["missed_calls"]:
            raise ValueError("The requested threshold misses additional calls on reviewed validation")
        mode = "call_only"
        objective = "Raise the call threshold as requested, preserving reviewed validation call recall"
    else:
        if not {(0, None), (1, 0), (1, 1)} <= {(row.call_llm, row.needs_deep) for row in validation}:
            raise ValueError("Validation must cover all three routes")
        call, deep, before, after = tighten(scores, old["call"], old["deep"], deep_only=deep_only)
        if (after["call"]["false_calls"], after["deep_end_to_end"]["false_calls"]) >= (
            before["call"]["false_calls"], before["deep_end_to_end"]["false_calls"],
        ):
            raise ValueError("No tighter thresholds reduce validation over-escalation")
        mode = "deep_only" if deep_only else "both_thresholds"
        objective = "Minimize false calls, then false deep routes, preserving validation recall"
    new = {"call": call, "deep": deep}
    configured = TrainConfig.model_validate({
        **config.model_dump(), "call_threshold": call, "deep_threshold": deep,
        "output_dir": output.resolve().relative_to(ROOT).as_posix(),
    })
    train = read_samples(data / "train.jsonl")
    manifest["metrics"] = {"train": router_metrics(split_scores(router, train), call, deep),
                           "validation": after}
    manifest["threshold_calibration"] = {
        "parent_manifest_sha256": file_sha256(manifest_path),
        "validation_sha256": fit_files["validation.jsonl"],
        "validation_groups": len({row.group_id for row in validation}),
        "mode": mode,
        "objective": objective,
        "thresholds_before": old, "thresholds_after": new,
        "validation_before": before, "validation_after": after,
    }
    output.mkdir(parents=True, exist_ok=False)
    for name in ("weights.pt", "features.joblib"):
        shutil.copyfile(bundle / name, output / name)
    config_path = output / "config.json"
    config_path.write_text(configured.model_dump_json(indent=2) + "\n", encoding="utf-8")
    manifest["saved_config_sha256"] = file_sha256(config_path)
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest["threshold_calibration"], indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--deep-only", action="store_true", help="Leave call decisions unchanged")
    mode.add_argument("--call-threshold", type=float, help="Use this higher call threshold and keep deep fixed")
    args = parser.parse_args()
    torch.set_num_threads(1)
    recalibrate(args.bundle, args.output, deep_only=args.deep_only, call_threshold=args.call_threshold)


if __name__ == "__main__":
    main()
