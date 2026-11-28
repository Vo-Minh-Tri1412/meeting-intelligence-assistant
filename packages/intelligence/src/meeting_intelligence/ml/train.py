"""Explicitly gated training entry point. The default only validates data/configuration."""

import argparse
import copy
import json
import random
import tomllib
from pathlib import Path

from meeting_intelligence.ml.config import ROOT, TrainConfig, load_config
from meeting_intelligence.ml.data import (
    file_sha256,
    read_manifest,
    read_samples,
    validate_splits,
)
from meeting_intelligence.ml.metrics import acceptance_report, router_metrics, select_thresholds
from meeting_intelligence.ml.source_policy import approved_training_sources


def preflight(config: TrainConfig, *, development: bool = False) -> tuple[dict, dict]:
    if config.architecture != "mlp" and not development:
        raise ValueError(f"Train {config.architecture} with --development, then evaluate the frozen bundle")
    registry_path = ROOT / "configs/datasets.toml"
    registry = tomllib.loads(registry_path.read_text(encoding="utf-8"))["datasets"]
    directory = ROOT / config.data_dir
    manifest = read_manifest(directory, development=development)
    if manifest.get("schema_version") != "1.0":
        raise ValueError("Unsupported prepared-data manifest version")
    if manifest["label_policy"] != config.label_policy:
        raise ValueError("Prepared label policy differs from training config")
    if (config.input_policy == "live-window-v1"
            and manifest.get("test_lock_sha256") != manifest["files"]["test.jsonl"]):
        raise ValueError("Prepare the Phase 2 data with its locked test export")
    if manifest["registry_sha256"] != file_sha256(registry_path):
        raise ValueError("Dataset registry changed; revalidate reviewed data as a new version")
    policy_hash = manifest.get("annotation_policy_sha256")
    if policy_hash and policy_hash != file_sha256(ROOT / "configs/annotation.toml"):
        raise ValueError("Local-use policy changed; revalidate reviewed data")
    names = ("train", "validation") if development else ("train", "validation", "test")
    splits = {name: read_samples(directory / f"{name}.jsonl") for name in names}
    actual_sources = {row.source for rows in splits.values() for row in rows}
    recorded_sources = set(manifest["source_receipts"])
    if not actual_sources <= recorded_sources or (not development and recorded_sources != actual_sources):
        raise ValueError("Manifest must cover the provenance of every input source")
    for name in actual_sources:
        entry = registry[name]
        if file_sha256(ROOT / entry["target"] / "receipt.json") != manifest["source_receipts"][name]:
            raise ValueError(f"Source receipt changed: {name}")
    for split, samples in splits.items():
        if any(row.split != split for row in samples):
            raise ValueError(f"Wrong split declared inside {split}.jsonl")
        for row in samples:
            if row.annotation.get("input_policy", "anchor-v1") != config.input_policy:
                raise ValueError(f"Sample input policy differs from training config: {row.sample_id}")
            if config.input_policy == "live-window-v1":
                if row.annotation.get("origin") != "human":
                    raise ValueError(f"Live window needs explicit human review: {row.sample_id}")
                if row.needs_deep is not None and row.annotation.get("effort_profile") != config.effort_profile:
                    raise ValueError(f"Effort label provenance differs from training config: {row.sample_id}")
    summary = validate_splits(
        [row for rows in splits.values() for row in rows],
        approved_training_sources(ROOT, registry),
        development=development,
    )
    if (ROOT / config.output_dir).exists():
        raise ValueError("Output already exists; choose a new version to preserve previous artifacts")
    return splits, summary


def execute_training(config: TrainConfig, splits: dict, config_path: Path) -> dict:
    # Heavy imports and all parameter updates are unreachable without --execute.
    import joblib
    import numpy as np
    import sklearn
    import torch
    from torch.utils.data import DataLoader, Dataset

    from meeting_intelligence.ml.features import RouterFeatures
    from meeting_intelligence.ml.model import make_router, masked_router_loss
    from meeting_intelligence.ml.window_features import (
        CallEvidenceWindowFeatures,
        DecisionWindowFeatures,
        WindowFeatures,
    )

    random.seed(config.seed)
    np.random.seed(config.seed)
    torch.manual_seed(config.seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(config.seed)
    device_name = config.device
    if device_name == "auto":
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    if device_name == "cuda" and not torch.cuda.is_available():
        raise ValueError("CUDA requested but unavailable; explicitly choose CPU or fix the ML environment")
    device = torch.device(device_name)
    encoder_class = {
        "window-linear": WindowFeatures,
        "decision-linear": DecisionWindowFeatures,
        "decision-linear-evidence": CallEvidenceWindowFeatures,
    }.get(config.architecture, RouterFeatures)
    encoder = encoder_class(config).fit(splits["train"])

    class EncodedDataset(Dataset):
        def __init__(self, rows):
            self.rows = rows
            self.matrix = encoder.transform(rows)

        def __len__(self):
            return len(self.rows)

        def __getitem__(self, index):
            row = self.rows[index]
            x = torch.from_numpy(self.matrix[index].toarray().ravel())
            y = torch.tensor([row.call_llm, row.needs_deep or 0], dtype=torch.float32)
            mask = torch.tensor(row.call_llm == 1 and row.needs_deep is not None)
            return x, y, mask

    generator = torch.Generator().manual_seed(config.seed)
    train_dataset = EncodedDataset(splits["train"])
    train_loader = DataLoader(train_dataset, batch_size=config.batch_size,
                              shuffle=True, generator=generator, num_workers=0)
    train_eval_loader = DataLoader(train_dataset, batch_size=config.batch_size, num_workers=0)
    validation_loader = DataLoader(EncodedDataset(splits["validation"]),
                                   batch_size=config.batch_size, num_workers=0)
    model = make_router(config, encoder.input_dim).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=config.learning_rate,
                                  weight_decay=config.weight_decay)

    def predict(loader):
        model.eval()
        call_truth, call_probs, deep_truth, deep_probs = [], [], [], []
        call_loss_sum = deep_loss_sum = 0.0
        total = known = 0
        with torch.inference_mode():
            for x, y, mask in loader:
                logits = model(x.to(device))
                targets = y.to(device)
                losses = torch.nn.functional.binary_cross_entropy_with_logits(
                    logits, targets, reduction="none")
                mask_device = mask.to(device)
                call_loss_sum += losses[:, 0].sum().item()
                deep_loss_sum += losses[mask_device, 1].sum().item()
                total += len(y)
                known += mask.sum().item()
                probabilities = logits.sigmoid().cpu()
                call_truth.extend(y[:, 0].int().tolist())
                call_probs.extend(probabilities[:, 0].tolist())
                deep_truth.extend(int(label) if valid else None for label, valid in zip(
                    y[:, 1].tolist(), mask.tolist(), strict=True,
                ))
                deep_probs.extend(probabilities[:, 1].tolist())
        return {
            "loss": call_loss_sum / total + config.effort_loss_weight * deep_loss_sum / max(1, known),
            "call": (call_truth, call_probs), "deep": (deep_truth, deep_probs),
        }

    def evaluate(loader):
        return router_metrics(predict(loader), config.call_threshold, config.deep_threshold)

    history = []
    best_loss, best_state, best_epoch, stale = float("inf"), None, None, 0
    for epoch in range(1, config.epochs + 1):
        model.train()
        for x, y, mask in train_loader:
            optimizer.zero_grad(set_to_none=True)
            logits = model(x.to(device))
            loss = masked_router_loss(logits, y.to(device), mask.to(device), config.effort_loss_weight)
            if config.l2_weight:
                loss = loss + config.l2_weight * sum(
                    parameter.square().sum() for parameter in model.parameters() if parameter.ndim > 1
                )
            if not torch.isfinite(loss):
                raise ValueError("Non-finite training loss; no model bundle saved")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
            optimizer.step()
        validation = evaluate(validation_loader)
        history.append({"epoch": epoch, "train": evaluate(train_eval_loader), "validation": validation})
        print(json.dumps(history[-1]))
        if validation["loss"] < best_loss:
            best_loss = validation["loss"]
            best_epoch = epoch
            best_state = copy.deepcopy({key: value.detach().cpu() for key, value in model.state_dict().items()})
            stale = 0
        else:
            stale += 1
            if stale >= config.patience:
                break
    if best_state is None:
        raise ValueError("No finite validation result; no model bundle saved")
    model.load_state_dict(best_state)
    if config.input_policy == "live-window-v1":
        call_threshold, deep_threshold = select_thresholds(predict(validation_loader))
        config = config.model_copy(update={"call_threshold": call_threshold, "deep_threshold": deep_threshold})
    metrics = {"train": evaluate(train_eval_loader), "validation": evaluate(validation_loader)}
    acceptance = {"passed": False, "reason": "independent_test_pending"}
    if "test" in splits:
        # The test set is used once, after validation-only model selection.
        test_loader = DataLoader(EncodedDataset(splits["test"]), batch_size=config.batch_size, num_workers=0)
        metrics["test"] = evaluate(test_loader)
        acceptance = acceptance_report(config.input_policy, splits["test"], metrics)
    out = ROOT / config.output_dir
    out.mkdir(parents=True, exist_ok=False)
    torch.save(best_state, out / "weights.pt")
    joblib.dump(encoder, out / "features.joblib")
    (out / "config.json").write_text(config.model_dump_json(indent=2) + "\n", encoding="utf-8")
    manifest = {
        "schema_version": "1.0", "input_dim": encoder.input_dim,
        "outputs": ["call_llm", "needs_deep"], "device": device_name,
        "torch_version": torch.__version__, "sklearn_version": sklearn.__version__,
        "config_sha256": file_sha256(config_path),
        "saved_config_sha256": file_sha256(out / "config.json"),
        "data_manifest_sha256": file_sha256(ROOT / config.data_dir / "manifest.json"),
        "weights_sha256": file_sha256(out / "weights.pt"),
        "features_sha256": file_sha256(out / "features.joblib"),
        "best_epoch": best_epoch, "history": history, "metrics": metrics,
        "fit_files": {f"{name}.jsonl": file_sha256(ROOT / config.data_dir / f"{name}.jsonl")
                      for name in ("train", "validation")},
        "acceptance": acceptance,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return metrics


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "configs/router_baseline.toml")
    parser.add_argument("--execute", action="store_true", help="Explicitly permit optimizer steps")
    parser.add_argument("--development", action="store_true", help="Train on train and validation only")
    args = parser.parse_args(argv)
    try:
        config = load_config(args.config)
        splits, summary = preflight(config, development=args.development)
        print(json.dumps({"mode": "train" if args.execute else "preflight_only", "splits": summary}))
        if args.execute:
            print(json.dumps(execute_training(config, splits, args.config), indent=2))
        else:
            print("Preflight passed. No features fitted, optimizer steps or artifacts created.")
        return 0
    except (OSError, ValueError, KeyError) as exc:
        print(f"Router preparation required: {exc}")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
