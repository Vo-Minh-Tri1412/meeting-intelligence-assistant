# Transcript input contract

## Confirmed input

Team 2 needs transcript **time, speaker and content** from Team 1. It processes live meeting conversation and owns both ML routing and LLM extraction.

The project owner approved contract v0.1 and its streaming metadata on 2026-10-13. Teams 1 and 2 should implement this boundary; changes should be versioned and coordinated with consumers.

## Example

```json
{
  "schema_version": "0.1.0",
  "meeting_id": "meeting-demo",
  "segment_id": "segment-0042",
  "sequence": 42,
  "revision": 1,
  "start_ms": 12500,
  "end_ms": 15300,
  "speaker_id": "speaker-02",
  "text": "Quân phụ trách báo cáo, hạn nộp là thứ Sáu.",
  "is_final": true
}
```

## Field meanings

| Field | Meaning |
|---|---|
| `schema_version` | Boundary contract version |
| `meeting_id` | Stable meeting/session identifier |
| `segment_id` | Stable segment identifier within a meeting |
| `sequence` | Meeting-level ordering index allocated by the producer; stable across revisions |
| `revision` | Increasing version when the same segment is corrected |
| `start_ms` | Milliseconds from the meeting's audio origin |
| `end_ms` | Optional end offset; null if not provided |
| `speaker_id` | Stable speaker label, or null when unknown |
| `text` | Transcript content, with original wording retained |
| `is_final` | Whether the ASR provider has finalized this segment version |

A speaker label is not automatically a verified member identity. A segment is not necessarily a complete sentence. A finalized ASR segment is not a confirmed meeting decision.

## Confirmed streaming rules

- Resending the same ID/revision/content is a duplicate.
- A correction uses the same ID and a higher revision.
- Reusing the same ID/revision for different content is invalid.
- Older revisions must not overwrite newer text.
- The producer allocates an increasing sequence for new segments within a meeting. Revisions preserve the segment's sequence.
- Splitting, merging or retracting a finalized segment is outside v0.1; a later protocol version can add it.
- Partial segments may be displayed. Proposal-producing processing uses finalized segment versions and dialogue context.

## Time and context

Audio offsets are not calendar timestamps. Meeting metadata must separately provide the audio origin's timezone-aware wall-clock time and timezone.

Resolve relative expressions against the utterance's time and context. A final review after midnight must not silently reinterpret an earlier “tomorrow” using the review's date.

Current workspace data, draft proposals and retrieved history are separate context inputs; they do not belong inside the transcript text field.

## Source of truth

Python contract: `packages/contracts/src/meeting_contracts/models/transcript.py`.

Exported JSON Schema: `packages/contracts/generated/json_schema/transcript.schema.json`.

Generated TypeScript: `apps/web/src/shared/contracts.generated.ts`.

Regenerate derived files when the Python definition changes. Existing generation tooling validates shape; it does not implement stream deduplication or semantic calendar validation.

Team 2's output contract remains a separate design task with Team 3. It should identify proposed operations, target entities, missing information, source segments/revisions and the state version used for reasoning.
