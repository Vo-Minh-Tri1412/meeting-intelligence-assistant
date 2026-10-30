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
   by unlabelled, AI-labelled or human-labelled conversations.
2. Click a turn for a whole-turn anchor, or select text inside one turn. The marker goes
   at the selection's end. Offsets are Unicode code points, including for emoji.
3. Choose `non / fast / deep`, enter your annotator name and save. Shortcuts: J/K move,
   1/2/3 choose a label, Ctrl+Enter saves. Notes are optional.
4. `Gợi ý bằng Gemini` sends only prior turns and the current prefix through the anchor to
   the configured fast Gemini model. One explicit action makes one API request; no bulk
   inference happens automatically. This uses the key's quota. Keys remain server-side.
5. AI suggestions show an AI badge, model, prompt version and reason. Saving or confirming
   through the human action makes the current label Human, even when its value stays the
   same. The original AI event remains visible in history. AI cannot overwrite Human.
6. Export an immutable local DVC snapshot. The default router export includes only current
   human labels; AI labels and the complete event history remain in the snapshot files.

The UI can reveal later dialogue for inspection, but it is excluded from AI requests and
router features at earlier anchors. Expected final task lists and QMSum reference answers
are not loaded into model-visible context. AI labels are suggestions, not measured evidence
that one model profile outperforms another.

## Storage, provenance and dataset policy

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
