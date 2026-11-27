# Evaluation

This area follows the [architecture](../docs/architecture/SYSTEM.md) and [development workflow](../docs/development/WORKFLOW.md).

## Live Gemini replay

Run from the repository root in the usual Python environment:

```powershell
uv run --no-sync python -m evaluation.extraction.run_meeting_cases
uv run --no-sync python -m evaluation.extraction.run_meeting_cases --run-gemini
```

The first command lists cases without a network request. The second uses the project's
Gemini credentials and writes the case-by-case result to
`evaluation/reports/llm_meeting_cases.json`. Each runnable case uses the same worker
as the live room, with a fixed meeting timestamp, segment IDs and expected actions.
The report lists the configured model, profile, elapsed time, expected and observed
results, and reasons for failures. Synthetic cases have `reviewer: null` until a
reviewer has signed off. The real recording is reported as pending until its
reference and use with Gemini are approved. Keep externally supplied cases and
reports with private content in local, ignored paths and pass `--cases` as needed.

## Pending-card context pilot

`LIVE_PENDING_CONTEXT_ENABLED=true` sends pending card context for live MultiTrack rooms. The default is `false`.
From the repository root, replay the same fictional windows with and without pending card context:

```powershell
node evaluation/extraction/replay_live_context.mjs
node evaluation/extraction/replay_live_context.mjs --run-llm
node evaluation/extraction/replay_live_context.mjs --run-llm --router-bundle <bundle> --router-python <python>
```

The first run uses mocked provider and router decisions to verify the mechanics. The second uses the configured fast
LLM profile. Supply a qualified router bundle to also test the active router. The JSON report includes correct card
updates, duplicates, skipped corrections, provider-reported input tokens when available, and p95 latency.

## ML router

The [joint Vietnamese fixture](router/vi_joint_windows_20261127.jsonl) contains
36 fictional windows across 12 meetings. Each row includes a binary call label
and expected workspace or draft actions. Golden actions are stored in
`annotation.expected_proposals` and stay outside the router input.

```powershell
.\.venv-ml-cpu\Scripts\python.exe -m evaluation.router.score_diagnostic --call-only --bundle artifacts/intelligence/router_live_window_v2_call_0655_20261127 --dataset evaluation/router/vi_joint_windows_20261127.jsonl --report evaluation/reports/vi_joint_router_new_run.json
```

Omit `--call-only` with the default `vi_live_windows_20261127.jsonl` corpus to
score all three routes. A response without a prediction is reported as unavailable.
Use `evaluation.router.recalibrate_thresholds` to freeze a new development bundle
from the reviewed validation split before running independent acceptance.

The local CPU baseline is `artifacts/intelligence/router_baseline_v1`. Its manifest records
train, validation and test metrics, the selected epoch and the Phase 2 gate results. The
baseline uses reviewed anchor-level data. The active gate requires reviewed live windows
and matching Gemini model and prompt provenance.

Generate candidates from the local corpus with the baseline meeting groups excluded.

```powershell
node scripts/prepare_router_windows.mjs --corpus --exclude data/annotations/intelligence/router_reviewed/meeting_vi_pilot_20261122.jsonl --output data/annotations/intelligence/router_review_drafts/window_v1_candidates.jsonl
```

For actual live captures, pass `--snapshots PATH` in place of `--corpus --exclude ...`.
Each JSONL row supplies `source`, `source_id`, `group_id`, `split`, already captured
`segments`, the `pending_segment_ids` and the `cards` visible before the run. The same
input function serves the exporter and the live analyzer. The corpus simulation uses
transcript timestamps as finalization times, a 60-second interval and empty draft state.

Review windows from each split independently. Set `reviewed=true`, `reviewer` and
`label_reason` on reviewed copies, and record `annotation.origin="human"`.
Set `call_llm=0` with `needs_deep=null` for `non`, `{1, 0}` for `fast`, and `{1, 1}`
for `deep`, ordered as `(call_llm, needs_deep)`. A label can keep `needs_deep=null`
when a call is warranted but its level remains uncertain. For known effort labels,
set `annotation.effort_profile` from the training configuration. Legacy Gemini labels
use the fast model, deep model and prompt version. Other profiles use
`provider:model:effort` for each model, followed by the exact prompt version.
Assign these labels after reviewing results from the matching profiles. Label the
context shown at decision time and keep the test selection fixed. Download the
reviewed train and validation rows from Context Studio. Pass the locked test export
and its adjacent `.manifest.json` to the prepare step.

```powershell
uv run --no-sync python scripts/prepare_router_data.py --reviewed data/annotations/intelligence/router_reviewed/phase2-train-reviewed.jsonl --reviewed data/annotations/intelligence/router_reviewed/phase2-validation-reviewed.jsonl --locked-test data/annotations/intelligence/router_reviewed/phase2_window_test_reviewed_v1.jsonl --output data/processed/intelligence/router_live_window_v1
.\.venv-ml-cpu\Scripts\python.exe -m meeting_intelligence.ml.train --config configs/router_live_window.toml --execute
```

Model and thresholds are selected on validation. Test metrics are computed after selection.
The manifest records sample and group coverage, per-head precision/recall/F1, end-to-end
deep recall and the train–validation F1 gaps. The baseline corpus and its derived model
are local-only DVC outputs.

### Model v2 and its independent test

Train the regularized candidate with `--development`. It reads train and validation only
and records their hashes, the selected checkpoint and the validation-selected thresholds.
Its manifest keeps the model ineligible for active routing until an independent test passes.

```powershell
.\.venv-ml-cpu\Scripts\python.exe -m meeting_intelligence.ml.train --config configs/router_live_window_v2_regularized.toml --development --execute
```

Review **Test mới · Họp nhóm tiếng Việt**, then export and lock that batch with its own
adjacent manifest once it meets the required coverage. Eligible sources are real Vietnamese
team or project meetings. The IUH batch uses source timestamps and includes links to the
recordings for transcript review. The evaluation command verifies source and inputs, rejects
overlap with earlier splits, and scores the frozen weights and thresholds. It creates a
qualified bundle only if all gates pass.

The 15 windows from IUH groups 5 and 9 were inspected in the 2026-11-26 DeepSeek diagnostic
replay. Use unseen meetings for independent acceptance of changes developed from that replay.
Record provider failures as unavailable outputs when comparing effort profiles.

```powershell
.\.venv-ml-cpu\Scripts\python.exe -m scripts.evaluate_frozen_router --bundle artifacts/intelligence/router_live_window_v2_regularized --locked-test data/annotations/intelligence/router_reviewed/phase2_vi_team_meetings_reviewed.jsonl --report evaluation/reports/router_live_window_v2_team_test.json --qualified-output artifacts/intelligence/router_live_window_v2_qualified
```

The Context Studio task-pair review batch contains 12 windows from three Vietnamese
team meetings. Use it to review assignments against the source transcript. The
separate deployment acceptance requires at least 60 windows, 12 groups, and 15
reviewed windows per class.

## Phase review and deployment

Use `--probe-profiles --acceptance` with `--run-gemini` to verify both configured models
and require the reviewed Phase 2 replay gate. Use a new `--output` for each run. Participant
and real cases use `source_kind`, `reviewer` and `gemini_use_approved: true`; without review
and approval they stay pending. Prefer a local `--cases` manifest for private transcripts.

For a room demo, set `LIVE_AUDIO_ENABLED=true`, the same `LIVE_AUDIO_SECRET` on both
servers and `LIVE_AUDIO_TIMEOUT_S=60`. Start FastAPI on loopback and check `/api/health`
before starting the Express host. For the baseline set `LIVE_ROUTER_MODE=observe`,
`LIVE_ROUTER_BUNDLE=artifacts/intelligence/router_baseline_v1` and
`LIVE_ROUTER_PYTHON_EXECUTABLE=.venv-ml-cpu/Scripts/python.exe` on the backend. Test mic,
automatic interval, manual analysis and the voice phrase, and verify the host and member
can both see results and evidence links. For public HTTPS, repeat from two remote devices
with the public host's URL and record ASR startup time and router/Gemini responses.

Set `LIVE_ROUTER_MODE=active` and point to the Phase 2 bundle after its acceptance gate
passes. A bundle below the gate continues recording predictions in observe mode. A missing,
failed, timed-out, abstained or invalid prediction uses the configured LLM profile.
Restart the backend with `observe` to roll back to measuring decisions while keeping
fixed-profile calls.
