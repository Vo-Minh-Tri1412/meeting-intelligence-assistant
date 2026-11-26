"""Source verification for the test-only corpus of real Vietnamese meetings."""

import json
from pathlib import Path
from urllib.parse import urlsplit

from meeting_intelligence.ml.data import RouterSample, file_sha256, read_samples

SOURCE = "real_vi_team_meetings"
BATCH = "phase2-real-vi-team-meetings-20261122-v1"
TASK_PAIRS_BATCH = "vi-task-pairs-20261127-v1"
EXCLUDED_BATCH = "phase2-real-vi-meetings-20261122-v1"
RAW = Path("data/raw/intelligence/vi_team_holdout_20261122")
DRAFTS = Path("data/annotations/intelligence/router_review_drafts")
CANDIDATES = DRAFTS / "phase2_vi_team_meetings_candidates.jsonl"
REVIEW_BATCHES = {
    BATCH: (RAW, CANDIDATES),
    TASK_PAIRS_BATCH: (
        Path("data/raw/intelligence/vi_task_meetings_20261126"),
        DRAFTS / "vi_task_pairs_20261127_candidates.jsonl",
    ),
}


def verify_real_test(root: Path, test: list[RouterSample], *, batch_id: str = BATCH) -> str:
    if any(row.source != SOURCE or row.split != "test" for row in test):
        raise ValueError("Active routing requires a holdout from real Vietnamese team or project meetings")
    raw, candidate_path = REVIEW_BATCHES[batch_id]
    receipt_path = root / raw / "receipt.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    if receipt["batch_id"] != batch_id or receipt["language"] != "vi":
        raise ValueError("Unexpected real meeting source receipt")
    for group in receipt["groups"].values():
        host = urlsplit(group["url"]).hostname or ""
        if (group.get("meeting_type") not in {"team", "project"}
                or host == "quochoi.vn" or host.endswith(".quochoi.vn")):
            raise ValueError("Only real Vietnamese team or project sources are eligible")
    for name, digest in receipt["files"].items():
        if Path(name).name != name or file_sha256(root / raw / name) != digest:
            raise ValueError(f"Real meeting source integrity failed: {name}")
    if file_sha256(root / candidate_path) != receipt["candidate_sha256"]:
        raise ValueError("Real meeting candidate snapshot has changed")
    candidates = {row.sample_id: row for row in read_samples(root / candidate_path)}
    for row in test:
        original = candidates.get(row.sample_id)
        if original is None or row.group_id not in receipt["groups"] or any(
            getattr(row, key) != getattr(original, key)
            for key in ("source", "source_id", "group_id", "split", "text", "context", "draft_context")
        ):
            raise ValueError("Reviewed sample differs from its verified meeting record")
    return file_sha256(receipt_path)
