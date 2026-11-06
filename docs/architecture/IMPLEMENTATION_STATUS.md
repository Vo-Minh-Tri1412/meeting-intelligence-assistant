# Implementation status

Updated: 2026-11-06. This page describes executable code; the decision record and CT report
also contain design goals. A configured model or written contract is not an implemented tool.

## LLM capability count

There are **four invocation workflows**, **two manually selected profiles**, and
**zero executable task/calendar tools**. HTTP, CLI and browser transports of the WAV use case
count as one workflow, not three separate AI features.

| Workflow | Input → output | Actual integration |
|---|---|---|
| Meeting agent | Interactive messages or a UTF-8 transcript → assistant text | `meeting-agent`; official `google-genai` SDK, multi-turn memory and explicit context guard |
| Audio analysis | WAV → VAD/S01/S02 → shared transcript → optional assistant text | `meeting-audio-demo`, `/audio-demo` and `POST /api/meetings/{id}/analyze-audio` share one use case |
| Annotation suggestion | Dialogue prefix ending at an anchor → `non/fast/deep`, reason, dual confidence and evidence | Context snapshot, missing/low-confidence review queue, immutable AI history and Human takeover |
| Source curation judge | Locally sanitized full conversation → relevance/confidence verdict | Explicit opt-in CLI mode; isolated requests, cache, budget checks, dedup and mandatory deterministic gate |

The fast profile uses low thinking effort; deep uses high effort. Model IDs come from
configuration. Selection is manual. The documentation update does not establish current
account access/quota or a new live deep-model benchmark.

The agent prompt can describe proposed changes, cite evidence and ask for missing owners,
dates or identities. Its prose is not a validated canonical proposal batch.

## Six designed operations, no execution handlers yet

| Operation in the proposal design | Executable validator/tool/workspace mutation |
|---|---|
| `create_task`, `update_task`, `cancel_task` | Not implemented |
| `create_event`, `update_event`, `cancel_event` | Not implemented |

Provider automatic function calling is disabled. The tool-definition/handler directories
are placeholders; no approved task/calendar writes are connected to Gemini. RAG, automatic
ML gating/escalation, final reconciliation and durable LLM checkpoints are also future work.

## Module status

| Area | Implemented | Remaining boundary |
|---|---|---|
| Audio | VAD/STFT, S01 streaming backend, S02 offline backend, optional PhoWhisper adapter, file normalization and shared transcript output | Live browser PCM → ASR transport and diarization |
| Full-file test | Disk-backed uploads, bounded reader blocks, configurable budgets, one source timeline; 21-minute fixture acquired and processed | Recognition output remains fragmented; no human reference or WER claim |
| Intelligence | Gemini adapter, manual profiles, bounded conversation context and safe provider errors | Executable proposals, retrieval and automatic routing |
| ML/data | Untrained two-head PyTorch baseline, DVC acquisition, source policy and split/leakage guards | Reviewed router labels, training and measured model evaluation |
| Annotation | Human/AI labels, dual confidence, context snapshots, review queue, SQLite WAL, history and DVC exports | Confidence is self-assessed, not calibrated; reviewed labels are still required for training |
| Source curation | Local normalization/PII checks, dedup, optional Gemini judge, accepted/quarantine manifests and verified Studio import | Current 5CD artifact is a 30-record pilot with 20 accepted structural records; AI errors remain flagged for review |
| Web workspace | React/JSX views, account login, meeting records, two-party WebRTC and chat prototype | Browser meeting audio does not feed Python ASR/Gemini; AI panel files still contain mocks |
| Business workspace | Shared proposal design and ownership boundaries | Task/calendar application, conflict handling, undo and durable proposal lifecycle |

## UI boundaries

- `/audio-demo` is explicitly an **integration test UI**, added while normalizing the audio work.
- The React workspace and meeting UI originate in PR #12. The integration follow-up repairs
  path/contract synchronization, room authorization, password/session handling and optional Redis behavior.
- `/workspace` uploads and `/history?tab=uploads` use authenticated Node media APIs. File uploads persist under runtime/media; a queued Python worker runs FFmpeg, ASR and optional Gemini. `/media/:id` shows real transcript/analysis and supports reload, seeking and AI-only retry.
- Calendar and online meeting previews still use mocks. Uploaded media does not fabricate task/calendar proposals.
- `/workspace` and `/meet/:id` retain the backend-connected meeting prototype. The latter
  is distinct from the mock `/meeting/:id` route and has no live ASR/Gemini panel connection.
- README screenshots use fictional API responses and synthetic media. See the asset provenance note.

## Evidence and limits

The full-file run produced 209 non-empty segments over a 1279.745-second fixture. It verifies
file handling/timeline continuity, not recognition or extraction accuracy. See
[full-meeting verification](../../packages/audio/docs/FULL_MEETING_TEST.md).
Dataset payloads, private Drive credentials, live SQLite state and model weights remain outside Git.
