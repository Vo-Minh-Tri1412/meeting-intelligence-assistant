# Shared state and authority

| State | Meaning | Owner |
|---|---|---|
| Transcript ledger | Original text, audio offsets, segment revisions and source history | Team 3 storage, produced by Team 1 |
| Classification cursor | Finalized changes already scored by ML | Team 2 policy, persisted through Team 3 |
| Processing checkpoint | Input actually consumed by the last accepted processing result | Team 2 policy, persisted through Team 3 |
| Draft proposals | Suggested changes, unresolved references and missing fields | Team 2 interpretation, persisted through Team 3 |
| Committed workspace | Saved projects, members, tasks and calendar entries | Team 3 business rules and storage |

In the integrated web MVP, committed workspace records (`tasks`, `events`, `meetings`, `media`, `transcript_runs`) are persisted in MongoDB with owner isolation, versioned records, mutation history, and `source_refs` (`apps/labeler` uses SQLite WAL for annotation). Session state is not a trained ML label. Live streaming ML classification cursors and incremental processing checkpoints remain planned for post-MVP in-meeting mode.

For accepted proposals, applying a mutation and recording its history must be transactional.
Accepted processing results and their consumed-input checkpoint must also persist atomically.
Reject stale required state versions; new, unconsumed transcript arrivals remain pending.

The detailed context, asynchronous-result and final-review policy belongs to
[Team 2's context document](../../packages/intelligence/docs/context/STATE_AND_CONTEXT.md).
