# State and context strategy

**Status:** accepted context policy. Team 3 owns SQLite persistence for the MVP. No session-state engine is implemented. See the [shared state authority](../../../../docs/architecture/STATE.md).

## Four distinct kinds of state

| State | Contents | Authority |
|---|---|---|
| Transcript ledger | All received segments, revisions and source timings | Durable Team 3 storage; produced by Team 1 |
| Processing checkpoint | What a successful processing cycle actually consumed | Team 2 processing policy, persisted through a state port |
| Conversation draft | Proposed events/tasks, changes, missing fields and unresolved references | Team 2 interpretation, stored through Team 3 |
| Committed workspace | Actual projects, members, tasks and calendar records | Team 3 business rules and storage |

Workflow stages such as waiting, preparing context, calling a model, validating or retrying are not additional ML labels.

## Confirmed live context

Each model request should contain:
1. A frozen view of relevant committed workspace data and current drafts.
2. Transcript changes since the last successful processing checkpoint.
3. A bounded recent conversation window.
4. Older transcript or document evidence retrieved when relevant.
5. Unresolved questions, meeting time metadata and allowed operations.

The checkpoint is the last accepted processing result, not the last saved calendar edit. A meeting can discuss important information for a long time without committing an event.

Use a transcript change/version cursor, not only a timestamp or sequence number. An older segment can be corrected after a newer one has arrived.

## Request snapshot and asynchronous results

Record the request ID, transcript version, consumed source IDs/revisions, draft version, workspace version, model profile and prompt version.

Example:
- Request A reads transcript version 10.
- A new segment arrives, producing version 11.
- A succeeds using unchanged source revisions.
- Its checkpoint advances only through version 10.
- Version 11 remains pending for the next cycle.

New arrivals alone should not invalidate a result. If a consumed source was corrected, or required workspace/draft assumptions changed, reject or reprocess the stale result. The implementation must make this distinction explicitly.

Do not advance checkpoints for failed, stale or rejected extraction. A finalized no-call decision advances the classification cursor, but does not advance the successful-processing checkpoint. Preserve its content for later context retrieval.

## Context budget

Avoid both blindly replaying the whole transcript on every turn and blindly discarding older references.

If pending delta exceeds a model budget, use an explicit batching or source-linked compaction strategy. Do not truncate relevant data silently and then claim the checkpoint covers it.

Any running summary is derived memory with sources, not the authority for saved schedules. Retrieval must make revisions and source freshness visible.

## Final review

After audio capture ends, wait for the ASR producer to flush finalized segments. The deep/high-effort model can reconcile current drafts with the complete finalized transcript when it fits the input budget.

For long meetings, use source-linked partial reviews and a final reconciliation. Sending more text does not guarantee higher correctness; long input can increase latency and information retrieval remains imperfect. See [Gemini long-context guidance](https://ai.google.dev/gemini-api/docs/long-context).

Final review should produce a diff: recovered, changed, cancelled, unsupported and unresolved proposals. Team 3 validates any changes before committing them. Previously confirmed records must not be silently overwritten.

## Persistence and implementation details

Team 3 persists the ledger, cursors, snapshots and proposals in SQLite for the MVP. State ports keep Team 2 independent of SQL drivers. Structured context uses filtered queries; older text uses source-linked keyword/time/entity retrieval and an FTS5-backed search adapter.

Users may approve proposals during the meeting or at the end. Source dependency tracking, batching limits, restart/reconnect recovery and checkpoint transactions must implement the confirmed behavior above. They are implementation tasks, not a reason to mark the entire context strategy as provisional.

Finalized-segment splitting, merging and retraction are outside transcript v0.1.
