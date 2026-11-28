"""Select evidence from workspace records already authorized by the caller."""

import json
import re
from collections import Counter

_TERM = re.compile(r"[^\W_]{3,}", re.UNICODE)


def _terms(text: str) -> list[str]:
    return _TERM.findall(text.casefold())


def _rank(rows: list, terms: Counter, unique_key: str) -> list[dict]:
    unique = {}
    for row in rows:
        if not isinstance(row, dict) or not row.get(unique_key):
            continue
        key = row[unique_key]
        if key not in unique or (row.get("version") or 1) > (unique[key].get("version") or 1):
            unique[key] = row

    def score(row: dict) -> int:
        text = " ".join(str(row.get(field) or "") for field in (
            "title", "description", "owner", "participants", "location", "summary"
        ))
        return sum(min(terms[word], 4) for word in set(_terms(text)))

    # The database's existing order breaks ties.
    return sorted(unique.values(), key=score, reverse=True)


def select_workspace_context(context: dict, query: str, *, budget: int) -> dict:
    """Keep meeting/identity metadata and choose whole task, event and summary records."""
    terms = Counter(_terms(query))
    selected = {**context, "tasks": [], "events": []}
    ranked = {
        "tasks": _rank(context.get("tasks") or [], terms, "id"),
        "events": _rank(context.get("events") or [], terms, "id"),
    }
    destinations = {key: selected[key] for key in ranked}
    project = context.get("project")
    if isinstance(project, dict):
        histories = _rank(project.get("recent_meeting_summaries") or [], terms, "media_id")
        selected["project"] = {**project, "recent_meeting_summaries": []}
        ranked["history"] = histories
        destinations["history"] = selected["project"]["recent_meeting_summaries"]

    # UTF-8 byte budget is a conservative sizing heuristic. The adapter also
    # enforces its complete request limit and logs the provider's actual usage.
    remaining = max(0, budget - len(json.dumps(selected, ensure_ascii=False).encode("utf-8")))
    for index in range(max(map(len, ranked.values()), default=0)):
        for key, rows in ranked.items():
            if index >= len(rows):
                continue
            row = rows[index]
            cost = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 2
            if cost <= remaining:
                destinations[key].append(row)
                remaining -= cost
    if "context_manifest" in selected:
        project = selected.get("project") or {}
        selected["context_manifest"] = {
            **selected["context_manifest"],
            "included": {
                "tasks": len(selected["tasks"]), "events": len(selected["events"]),
                "documents": len(project.get("documents") or []),
                "prior_recaps": len(project.get("recent_meeting_summaries") or []),
            },
        }
    return selected
