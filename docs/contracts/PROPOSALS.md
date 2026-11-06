# Intelligence output contract v0.1

Status: accepted contract; post-meeting `ProposalBatch` v0.1 Pydantic schema & JSON Schema generation (`packages/contracts/src/meeting_contracts/models/proposals.py`), `GeminiProposalAnalyzer` + `normalize_proposal_batch` (`packages/intelligence`), and human-approved task/event mutations (`POST /actions/proposals/apply` in `apps/backend`) are implemented for the MVP. Streaming `snapshot` checkpoints and `supersedes_proposal_id` draft reconciliation remain reserved for post-MVP live in-meeting mode.
Team 2 produces proposals. Team 3 validates, displays and applies approved proposals.
Provider-specific function calls are internal to Team 2 and must be normalized at this boundary.

## Batch envelope

- schema_version: 0.1.0
- meeting_id and request_id: stable identifiers
- result: proposals, needs_clarification, or no_change
- snapshot: transcript change version, workspace version and draft version consumed
- proposals: list of canonical proposals
- questions: explicit clarification questions, if needed

## Proposal fields

- proposal_id: stable, unique idempotency key
- operation: create_task, update_task, cancel_task, create_event, update_event, or cancel_event
- project_id: identified workspace project
- target_id and target_version: required for modifications to existing records
- payload: operation-specific fields, never arbitrary executable code
- source_refs: segment_id/revision pairs supporting this proposal
- missing_fields: unresolved requirements
- status: ready or needs_clarification
- supersedes_proposal_id: optional replacement of a previous draft

Task fields include title, description, owner/member IDs, deadline and status.
Event fields include title, timezone-aware start/end, participant/member IDs and optional location.
An event requires its end to be strictly after its start; task deadlines can remain time points.
Updates contain only changed fields. Cancellation retains history instead of destroying evidence.
Dates derived from relative language use meeting/utterance time metadata.

## Interpretation and application

Team 2 must preserve ambiguity and source evidence. An empty result can be a successful no-change
interpretation; a malformed response is not a no-change result.
Function calling can query state/evidence or submit canonical proposals; it cannot bypass user approval.

Team 3 validates operation shape, allowed fields, source revisions, project/member/target existence,
required state versions, start/end ordering and duplicate proposal IDs. Already applied IDs return
the previous result instead of applying twice. Report conflicts; overlapping events need explicit
user acceptance. Unknown identities or missing dates remain unresolved.

Final reconciliation uses the same proposal vocabulary and explicitly identifies superseded drafts.
It must not silently replace previously approved records. Both teams coordinate version changes.
