# Source curation and annotation confidence

Updated: 2026-11-06. This extends the existing Studio and DVC workflow; it does not train a model.

Raw corpora stay immutable behind DVC. `scripts/curate_intelligence_data.py` verifies source
receipts, normalizes and screens text locally, deduplicates across registered sources, and
writes accepted and quarantine outputs. An optional isolated Gemini judge assesses source
relevance; its verdict does not assign router labels. A deterministic script gate still runs
after the judge. Studio imports require matching manifest, payload, source-map and raw-receipt hashes.

The default CLI mode is offline. External model calls require `--ai-mode sync_isolated` and
an explicit source entry in `configs/curation.toml`'s outbound policy. Each conversation uses
an isolated request; validated verdicts are cached by input/model/prompt/schema/context versions.
Request ceilings include failed model invocations; SDK retries have a separate configured bound.
Token ceilings are checked before each invocation, so the last response can exceed a remaining
token allowance. They are not an exact provider billing cap.

```powershell
uv run --locked --group data python scripts/curate_intelligence_data.py --source v5cd_multiturn_vi --pilot-limit 30
```

Use a new derivation/output version when preserving an existing pilot. The command refuses
to replace an existing output unless explicitly requested. Normal setup and tests make no live AI calls.

## Current 5CD pilot

The pinned raw source has 12,697 records. The existing curated artifact evaluated 30 candidates:
20 passed local acceptance gates and 10 were quarantined. The accepted slice contains 18
`unfiltered_local` records and 2 `judge_independent_eval` records. The historical pilot recorded
19 judge errors; its old successful-response counter is not a count of all attempted calls.
Review flags are retained. Local structural acceptance is not AI approval or human labeling.
Raw and derived payloads remain outside Git; only their DVC pointers are committed.

## Studio review

Gemini suggestions include separate confidence for calling the assistant and selecting fast/deep,
evidence references, uncertainty and a snapshot of the exact causal prefix. Future dialogue is
excluded. Missing/low confidence, truncated context, invalid evidence and unverified speakers
enter the review queue. These scores are self-assessed and uncalibrated.

Human confirmation creates a Human annotation, clears active AI confidence/snapshot fields,
and links to the original immutable AI history event. Human labels never inherit AI confidence.
Router exports use reviewed Human labels by default and retain source/family identifiers for
split-leakage checks. Training still requires the trainer's separate explicit execution flag.

Compatibility checks cover existing Studio databases, provenance through raw → gate → import →
annotation → export, DVC payload integrity, default dependency installation, model/cache/budget
guards and missing-confidence recovery. Tests use fictional text and fake providers.
