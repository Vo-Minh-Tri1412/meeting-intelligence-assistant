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
