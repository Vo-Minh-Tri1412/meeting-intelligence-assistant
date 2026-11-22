"""Binary metrics for each decision; no dependency on a training framework."""


def binary_metrics(truth: list[int], probabilities: list[float], threshold: float) -> dict:
    if len(truth) != len(probabilities):
        raise ValueError("Prediction/target length mismatch")
    if not truth:
        return {"count": 0, "precision": None, "recall": None, "f1": None, "accuracy": None}
    predictions = [int(value >= threshold) for value in probabilities]
    tp = sum(y == 1 and p == 1 for y, p in zip(truth, predictions, strict=True))
    fp = sum(y == 0 and p == 1 for y, p in zip(truth, predictions, strict=True))
    fn = sum(y == 1 and p == 0 for y, p in zip(truth, predictions, strict=True))
    precision = tp / max(1, tp + fp)
    recall = tp / max(1, tp + fn)
    return {
        "count": len(truth), "precision": precision, "recall": recall,
        "f1": 2 * precision * recall / max(precision + recall, 1e-12),
        "accuracy": sum(y == p for y, p in zip(truth, predictions, strict=True)) / len(truth),
        "false_calls": fp, "missed_calls": fn,
    }


def router_metrics(scores: dict, call_threshold: float, deep_threshold: float) -> dict:
    call, deep = scores["call"], scores["deep"]
    eligible = [index for index, label in enumerate(deep[0]) if label is not None]
    known = [index for index, label in enumerate(call[0]) if not label or deep[0][index] is not None]
    return {
        "loss": scores["loss"],
        "call": binary_metrics(*call, call_threshold),
        "deep_on_known_eligible": binary_metrics(
            [deep[0][i] for i in eligible], [deep[1][i] for i in eligible], deep_threshold
        ),
        "deep_end_to_end": binary_metrics(
            [int(deep[0][i] == 1) for i in known],
            [float(call[1][i] >= call_threshold and deep[1][i] >= deep_threshold) for i in known],
            0.5,
        ),
    }


def select_thresholds(validation: dict) -> tuple[float, float]:
    thresholds = [value / 100 for value in range(5, 100, 5)]

    def call_rank(threshold):
        metrics = binary_metrics(*validation["call"], threshold)
        return metrics["recall"] >= 0.90, metrics["f1"], metrics["recall"], threshold

    call = max(thresholds, key=call_rank)

    def deep_rank(threshold):
        metrics = router_metrics(validation, call, threshold)
        recall = metrics["deep_end_to_end"]["recall"] or 0
        effort_f1 = metrics["deep_on_known_eligible"]["f1"] or 0
        return recall >= 0.75, effort_f1, recall, threshold

    return call, max(thresholds, key=deep_rank)


def acceptance_report(input_policy: str, test_rows: list, metrics: dict) -> dict:
    counts = {
        "non": sum(row.call_llm == 0 for row in test_rows),
        "fast": sum(row.needs_deep == 0 for row in test_rows),
        "deep": sum(row.needs_deep == 1 for row in test_rows),
    }
    groups = len({row.group_id for row in test_rows})
    test = metrics["test"]
    gaps = {}
    for head in ("call", "deep_on_known_eligible"):
        train, validation = (metrics[split][head]["f1"] for split in ("train", "validation"))
        gaps[head] = abs(train - validation) if train is not None and validation is not None else None
    checks = {
        "live_window_inputs": input_policy == "live-window-v1",
        "test_samples": len(test_rows) >= 60,
        "test_groups": groups >= 12,
        "test_class_support": min(counts.values()) >= 15,
        "call_recall": (test["call"]["recall"] or 0) >= 0.90,
        "call_f1": (test["call"]["f1"] or 0) >= 0.80,
        "deep_f1": (test["deep_on_known_eligible"]["f1"] or 0) >= 0.75,
        "deep_end_to_end_recall": (test["deep_end_to_end"]["recall"] or 0) >= 0.75,
        "train_validation_f1_gap": all(gap is not None and gap <= 0.10 + 1e-12 for gap in gaps.values()),
    }
    return {
        "passed": all(checks.values()), "checks": checks, "test_groups": groups,
        "test_samples": len(test_rows), "test_classes": counts, "train_validation_f1_gap": gaps,
    }
