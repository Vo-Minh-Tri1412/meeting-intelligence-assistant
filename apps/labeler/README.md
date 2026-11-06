# Context Annotation Studio (local)

Visual end-of-span annotations for contextual conversations. Labels are `non`, `fast`,
`deep`; an unlabelled point is distinct from `non`. This tool does not run training.

## Start

From the repository root:

```powershell
uv sync --locked --group data
uv run --locked --group data meeting-labeler --import-data
```

Open `http://127.0.0.1:8765`. The server binds to loopback only. Subsequent starts can use
`./scripts/start_labeler.ps1`; that starts the local
app hidden, or reuses an already-running compatible instance. Process ID and logs stay in
`runtime/labeler/`. Stop the foreground CLI with Ctrl+C. For the hidden launcher, inspect
the saved PID/process command before stopping that process.

## Workflow

1. Select a source and conversation. The explorer supports title/ID search and filtering
   by unlabelled, AI-labelled, `Cần xem` (`needs_review`), or human-labelled conversations.
2. Click a turn for a whole-turn anchor, or select text inside one turn. The marker goes
   at the selection's end. Offsets are Unicode code points, including for emoji.
3. Choose `non / fast / deep`, enter your annotator name and save. Shortcuts: J/K move,
   1/2/3 choose a label, Ctrl+Enter saves. Notes are optional.
4. `Gợi ý bằng Gemini` sends only prior turns and the current prefix through the anchor to
   the configured fast Gemini model (`router-annotation-prefix-v2`), recording a concrete
   `ContextSnapshot` (`included_turn_ids`, `omitted_prior_turn_count`, `prefix_char_count`,
   `excluded_suffix_char_count`, `excluded_future_turn_count`, `content_sha256`, `model`,
   `thinking_level`, `prompt_version`, `context_policy`). One explicit action makes one
   isolated stateless API request; no bulk inference or cross-conversation history carryover
   happens. This uses the key's quota. Keys remain server-side.
5. AI suggestions display separated `call_confidence` (call vs `non`) and `effort_confidence`
   (`fast` vs `deep`; `null` for `non`), plus `uncertainty_reason`, `evidence_refs` and
   `context_sufficiency`. Missing or low confidence, unverified speakers (`speaker_status`), truncated
   context or AI contradictions surface in the `Cần xem` review queue rather than being
   dropped automatically. Saving or confirming through the human action makes the current
   label Human (`origin = "human"`), clears `ai_meta` and `context_snapshot` from the active
   human label, and links to the immutable original AI event via `reviewed_from_event_id`.
   AI cannot overwrite Human.
6. Export an immutable local DVC snapshot. The default router export includes only current
   human labels; AI labels, confidence metadata, `ContextSnapshot` and the complete event
   history remain in `history.jsonl` and the snapshot files.

The UI can reveal later dialogue for inspection, but it is excluded from AI requests and
router features at earlier anchors. Expected final task lists and QMSum reference answers
are not loaded into model-visible context. AI labels are suggestions, not measured evidence
that one model profile outperforms another.

## Curation gate, storage, provenance and dataset policy

- Curated external/mined sources follow the mandatory derived pipeline (`configs/curation.toml`
  and `scripts/curate_intelligence_data.py`): immutable `data/raw/intelligence/<source>/` ->
  local normalization & PII pre-flight -> optional isolated `gemini-3.8-flash` (`LOW`)
  source judge -> deterministic post-processing script gate -> `accepted/` (`conversations.jsonl`,
  `source_map.jsonl`, `accepted_manifest.json`) and `quarantine/` (`records.jsonl`,
  `quarantine_summary.json`). Studio only imports `curated_accepted` sources whose
  `accepted_manifest.json`, `source_map.jsonl` and raw `receipt.json` pass SHA-256 checks.
- Mutable index/current labels/history: `runtime/labeler/annotations.sqlite3`, with WAL,
  atomic current-label/history writes and optimistic per-anchor revision checks.
- Raw corpora and hashes: `configs/datasets.toml` and per-source DVC receipts/pointers.
- Annotation/local-use choices: `configs/annotation.toml`, separate from publisher licenses.
- Exports: `data/annotations/intelligence/studio_exports/<version>/`, with conversations,
  current annotations, all history, router JSONL and SHA-256 manifest. Adjacent `.dvc`
  pointers always set `push: false`. The live SQLite database is not DVC-tracked.

The owner explicitly authorized private local annotation/research of meeting-to-task on
2026-10-30. Its upstream license remains unspecified and its raw DVC push remains disabled.
That authorization is recorded locally; it does not assert a publisher license grant.
Human review of an annotation does not change whether its underlying conversation was
synthetically generated.

Imported context sources:

| Source | Conversations | Nature and split |
|---|---|---|
| Synthetic Meeting-to-Task | 86 | Scenario-generated meetings; deterministic conversation-level splits |
| QMSum | 232 | English meetings; original train/validation/test preserved |
| SEADialogues Vietnamese | 4,000 variants / 1,000 families | Synthetic multi-turn conversations, `lang=vie`; all four model variants of a seed share one split |
| 5CD Vietnamese Multi-Turn (`curated_accepted`) | 20 accepted records from a 30-record pilot; 12,697 raw | Passed local structural/PII gates; 18 unfiltered local and 2 judge-independent evaluation records. AI errors/review flags remain visible; these are not human-approved training labels. |

All these corpora remain local. Re-import is idempotent and checks source receipts; it never
overwrites annotations or silently replaces a changed conversation at the same source version.

## Training handoff

An export's `router.jsonl` maps `non` to `(call_llm=0, needs_deep=null)`, `fast` to `(1,0)`,
and `deep` to `(1,1)`. It includes position, current origin, actor/model, prompt version,
source revision and group/split identifiers. Full audit history is in `history.jsonl`.

To prepare a reviewed export later:

```powershell
uv run --locked --group data python scripts/prepare_router_data.py --reviewed data/annotations/intelligence/studio_exports/<version>/router.jsonl --output data/processed/intelligence/router_studio_v1
```

Preparation still checks class coverage, review state, duplicate IDs, normalized-text and
family leakage across splits. The separate trainer still requires an explicit `--execute`.
No training or automatic train invocation is part of this studio.

Tests use fictional conversations and fake model responses. Browser QA uses an isolated
fictional database rather than adding automated 'human' labels to real corpora.
