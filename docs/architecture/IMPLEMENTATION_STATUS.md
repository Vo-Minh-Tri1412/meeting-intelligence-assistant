# Implementation status

Updated: 2026-11-07. This page describes executable code; the decision record and CT report
also contain target-product design specifications for unimplemented post-MVP stages.

## LLM capability count

There are **five invocation workflows**, **two reasoning profiles (`fast` / `deep`)**, and
**six human-approved executable workspace operations**.

| Workflow | Input → output | Actual integration |
|---|---|---|
| Structured meeting & media synthesis | `TranscriptSegment[]` + `meeting_started_at` + `workspace_context` → `thought_summary` + validated `ProposalBatch` v0.1 | `GeminiProposalAnalyzer` (`google-genai` JSON Schema + `include_thoughts=True` + `503`/`504` capacity fallback), wired to post-meeting auto-upload and `/media/:id` |
| Clean-transcript lab | Timestamped speaker text / JSON segments → `thought_summary` + `ProposalBatch` v0.1 | `meeting_api.transcript_job` + `POST /actions/transcript-runs` + `/workspace?view=lab` |
| Meeting agent | Interactive messages or a UTF-8 transcript → assistant text | `meeting-agent`; official `google-genai` SDK, multi-turn memory and explicit context guard |
| Audio analysis (standalone) | WAV → VAD/S01/S02 → shared transcript → optional assistant text | `meeting-audio-demo` CLI and `POST /api/meetings/{id}/analyze-audio` share one use case |
| Annotation & curation | Dialogue prefix (`apps/labeler`) or PII-scrubbed conversation (CLI) → routing label / relevance verdict | SQLite WAL Annotation Studio with dual confidence & Human takeover; opt-in curation judge with deterministic gates |

## Six canonical operations — implemented with human approval

| Operation | Validation (`validator.py`) & approved mutation (`POST /actions/proposals/apply`) |
|---|---|
| `create_task`, `update_task`, `cancel_task` | Implemented; verifies `source_refs` / `target_id`, rejects generic speaker labels (`Speaker 1`) as `owner`, enforces `proposalId` idempotency, bumps `version`, and records audit history in MongoDB `tasks` |
| `create_event`, `update_event`, `cancel_event` | Implemented; enforces timezone-aware `end > start`, checks overlapping scheduled events (`409 OVERLAP_CONFLICT` unless `forceOverlap=true`), bumps `version`, and records audit history in MongoDB `events` |

Provider automatic function calling remains disabled: Gemini returns structured `ProposalBatch` drafts, and mutations execute only after human approval. Historical RAG, automatic mid-meeting ML gating/escalation (on the isolated GPU worker), streaming checkpoints, and single-track neural speaker diarization remain planned post-MVP work.

## Module status

| Area | Implemented in MVP | Remaining / post-MVP boundary |
|---|---|---|
| Online meeting (`/meet/:id`) | Up to **6 WebRTC Mesh participants**, password/roster checks, automatic background per-speaker mic capture (`useMeetingCapture`), and automatic on-hangup upload → per-speaker ASR → Gemini `deep` synthesis | Live mid-meeting AI panel fed by `onAudioChunk` (`1000ms`) + trained ML router |
| Media upload (`/media/:id`) | Streaming upload up to 2 GiB, FFmpeg 16 kHz WAV extraction (including headerless browser WebM), per-speaker track merging (`merge_isolated_track_segments`), optional `expectedSpeakers` voice clustering (`cluster_speakers_from_wav`), synced player + AI retry | Production neural speaker diarization on unhinted single-track uploads |
| Audio | VAD/STFT, S01 streaming backend, S02 offline backend, optional PhoWhisper adapter, file normalization and shared transcript output | Spontaneous multi-speaker WER tuning |
| Full-file test | Disk-backed uploads, bounded reader blocks, configurable budgets, one source timeline; 21-minute fixture acquired and processed | Recognition output remains fragmented; no human reference or WER claim |
| Intelligence | `GeminiProposalAnalyzer`, `normalize_proposal_batch`, CLI `meeting-agent`, manual profiles with `503`/`504` fallback, bounded context and safe provider errors | Historical RAG, streaming draft reconciliation, and automatic ML routing |
| ML/data (GPU) | Untrained two-head PyTorch baseline (`.venv-ml` / CUDA 12.8 profile), DVC acquisition, source policy and split/leakage guards | Reviewed router labels, GPU training, and live router deployment |
| Annotation | Human/AI labels, dual confidence, context snapshots, review queue, SQLite WAL, history and DVC exports | Confidence is self-assessed, not calibrated; reviewed labels are still required for training |
| Source curation | Local normalization/PII checks, dedup, optional Gemini judge, accepted/quarantine manifests and verified Studio import | Current 5CD artifact is a 30-record pilot with 20 accepted structural records; AI errors remain flagged for review |
| Workspace & hosting | Unified 100% English React/JSX UI, single-port Express (`:8000`), MongoDB tasks/events/media/meetings persistence, and `scripts/start_public_host.ps1` HTTPS tunnel launcher | Multi-project RBAC, guarded undo UI, and external calendar sync |

## UI boundaries

- Active routes in `apps/frontend/src/app/routes.jsx` (`/login`, `/signup`, `/workspace`, `/meet/:meetingId`, `/media/:mediaId`) are 100% English and connected to real Express + MongoDB + Python worker endpoints.
- Legacy mock preview pages, 1-on-1 Redis call prototypes, and the standalone Vietnamese `/audio-demo` HTML test screen have been removed.

## Evidence and limits

The full-file run produced 209 non-empty segments over a 1279.745-second fixture. It verifies
file handling/timeline continuity, not recognition or extraction accuracy. See
[full-meeting verification](../../packages/audio/docs/FULL_MEETING_TEST.md).
Dataset payloads, private Drive credentials, live SQLite state and model weights remain outside Git.
