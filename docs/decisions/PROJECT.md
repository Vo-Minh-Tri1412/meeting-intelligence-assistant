# Accepted project decisions

Updated: 2026-10-14. The project owner selected PyTorch and authorized resolution of the remaining
architecture choices. The choices below form the current baseline. Feature implementation remains
a separate task.

Runtime clarification, 2026-11-06: the integrated web prototype uses React/JSX, Express,
MongoDB and optional Redis for accounts/meeting records; annotation uses SQLite. Generated
TypeScript contracts do not make the UI a full TS implementation. The task/calendar store
and execution lifecycle remain pending. Use the [current stack](../architecture/TECH_STACK.md)
and [implementation status](../architecture/IMPLEMENTATION_STATUS.md) for executable scope;
the October choices below retain their historical decision context.

## Scope and ownership

- Live audio is the product input. Team 1 provides timestamped, speaker-labelled transcript segments.
- Three teams of two own audio/ASR, intelligence/LLM, and the workspace/application.
  See [members and assignments](../TEAM.md).
- Team members may use existing models, APIs or their own implementations behind agreed contracts.
- The first application supports projects, members, live transcripts, task/calendar proposals,
  user approval, conflict reporting and change history.
- Team 2 uses **PyTorch** for its own ML component. Reimplementing numerical training in NumPy
  is no longer the project baseline.

## ML and model routing

- Predict call eligibility and deep-processing need separately; a representation may be shared.
  Operation extraction belongs to the LLM, not to mandatory multiclass ML labels.
- Use at least two distinct LLM models: fast/low effort and deep/high effort.
- Select a profile using the effort prediction. A fast result failing semantic/output checks can
  escalate once. Missing context requires retrieval or clarification; infrastructure failures do
  not imply difficult reasoning.
- Deep/high effort handles final reconciliation after the ASR stream has finalized.
- Keep thresholds, context budgets, timeouts, tool rounds and retries configurable.

## Closed architecture choices

| Previous decision | Accepted baseline |
|---|---|
| 5: persistence | Team 3 owns durable state. Use SQLite for the single-backend MVP, with short transactions, WAL mode and foreign-key enforcement. MySQL is a later deployment adapter if concurrent writes/multiple backend instances justify it. |
| 8: function calls and output | Provider tool calls are validated and mapped to the canonical proposal contract. Read tools may query context. Changes become proposals; Team 3 validates and applies them after user approval. |
| 10: retrieval | Query structured current state directly. Use source-linked keyword/time/entity retrieval for historical meeting text, backed by SQLite FTS5 for the MVP. Semantic retrieval can replace the search adapter when evaluation justifies it. |
| 14: GPU | Keep accelerator libraries in an optional, isolated ML environment and GPU worker process. API, storage and UI remain independent of GPU imports. The initial Windows/Linux PyTorch profile uses CUDA 12.8 wheels; placement and batch sizes are deployment configuration. |

The original web baseline was **React + TypeScript + Vite**. The integrated prototype uses
React/JSX + Vite and generated TypeScript boundary contracts, as clarified above.

## Streaming, context and state

- Transcript contract v0.1 is accepted. Stable IDs, sequence and increasing revisions handle
  correction; duplicate/older revisions are ignored and conflicting content at one revision is invalid.
- Display partial segments; proposal-producing processing uses finalized segments plus dialogue context.
  Finalized splitting, merging and retraction are outside v0.1.
- Retain all transcript content even when ML selects no call. Classification and processing cursors
  are separate: a no-call decision advances classification, not the successful-processing checkpoint.
- Build live context from current committed/draft state, changes since the accepted checkpoint,
  bounded recent dialogue and relevant older evidence.
- Accept a result only while its consumed source revisions and required state assumptions remain valid.
  New arrivals alone remain pending and do not invalidate it.
- Final review produces source-linked differences and unresolved items. It never silently overwrites
  committed records. Use bounded source-linked reviews if the transcript exceeds the model budget.

## Application mutation rules

- Show proposals live; users can approve during a meeting or at its end.
- Team 3 checks targets, membership, dates, versions, duplicate requests and schedule conflicts.
- Report interval conflicts. An overlapping schedule needs explicit user acceptance before applying.
- Keep change history and support guarded undo; later modifications must not be overwritten blindly.
- Speaker labels are not verified member identities. Audio offsets are not calendar timestamps.

## Data and documentation

- Initialize **DVC at repository root**, shared by ASR and intelligence.
- Use a dedicated **Google Drive folder** as the shared DVC remote.
- Git contains source, configuration and DVC metadata; real datasets, labels, model bundles,
  recordings and runtime databases stay outside Git. Reviewed fictional fixtures are allowed.
- OAuth clients/tokens remain local. Each member authorizes its own account with folder access.
- Shared docs live under docs; module docs live beside their package. The English LaTeX report
  is shared by all six members: a written common overview and an ML/LLM CT design section.
  Audio/ASR and workspace sections now contain concept drafts; actual implementation/test
  and individual completion evidence must be updated for the MVP submission.

## Configuration and delegated implementation choices

Provider/model IDs, supported effort mappings, network transport details, tokenization, neural
architecture, corpus selection, label design and numerical hyperparameters are assigned to the
owning teams. They are not unresolved project approvals and are not reported as completed work.
No training or evaluation strategy is being prescribed in this decision pass.

At the original foundation pass, implementation covered environment/configuration, transcript
shape validation, DVC tooling and the report template. Current implementation has expanded;
the linked status/stack inventory records what is runnable. Architecture acceptance alone
continues to make no claim of implementation or evaluation results.
