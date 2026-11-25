# Architecture

Current executable scope and stack are recorded in [implementation status](IMPLEMENTATION_STATUS.md)
and [technology stack](TECH_STACK.md). Ownership/extension points below include planned behavior.

## Repository levels

| Path | Purpose |
|---|---|
| `apps/` | Executable entry points, transports, composition and web screens |
| `packages/contracts/` | Boundary data definitions, exported schemas and compatibility checks |
| `packages/audio/` | Team 1 audio/transcription processing |
| `packages/intelligence/` | Team 2 ML gating, effort selection, context, LLMs, RAG and tools |
| `packages/workspace/` | Team 3 business rules and persistence |
| `experiments/` | Offline training and research entry points |
| `evaluation/` | Repeatable router, effort, extraction and end-to-end evaluation |
| `data/` | Original data, labels, processed splits and small shared fixtures |
| `artifacts/` | Versioned model bundles; weights, vocabulary and preprocessing must stay together |
| `runtime/` | Local databases, recordings, uploads and logs |
| `configs/` | Configuration conventions and future non-secret configuration |
| `scripts/` | Environment and generation utilities |
| `docs/` | Shared decisions, contracts, architecture and report source |

A standalone Gemini terminal conversation starter, structured `ProposalBatch` v0.1 synthesis (`GeminiProposalAnalyzer`), deterministic proposal validation (`validator.py`), an untrained PyTorch router baseline, and DVC corpus tooling are implemented in `packages/intelligence`. Live mid-meeting ML routing, trained GPU router execution, neural single-track diarization, and historical RAG remain pending post-MVP work.
The WAV and uploaded-media VAD/ASR-to-Gemini flows are composed in `apps/api`; see the
[audio runbook](../../packages/audio/docs/RUNBOOK.md) and
[intelligence package guide](../../packages/intelligence/README.md).

## Package layers

- **domain:** business concepts and rules. It must not depend on an SDK, HTTP framework, UI or database driver.
- **application:** use cases that compose domain rules and declared interfaces.
- **ports:** interfaces for dependencies such as classifiers, LLM clients, context readers and repositories.
- **adapters:** provider, storage and transport-specific implementations.
- **tools:** Team 2 function definitions, dispatch and handlers that delegate to approved Team 3 capabilities.
- **prompts:** versioned LLM instructions and examples.
- **ml:** reusable numerical/model implementation shared by training and inference.

Shared contract types may be used at boundaries. Avoid importing another team's internal domain objects.

## Runtime ownership

The API composition layer connects audio output to text processing and workspace use cases. It does not contain semantic classification, provider prompts, or calendar conflict rules.

Team 3 owns durable transcript/session records, committed projects/tasks/calendars and application history. Team 2 owns the processing policy and the interpretation of transcript context; state access should be exposed through ports.

All transcript segments should be retained independently of the call gate. A skipped segment is still part of meeting history.

Team 2 returns proposals with source references. Team 3 resolves and checks IDs, dates, overlapping intervals, version conflicts and duplicate requests before changing committed data.

## Web organization

`apps/frontend` contains the unified 100% English React/JSX workspace, up to 6-participant self-hosted mediasoup SFU `MeetingRoom` (`/meet/:id`), synced `MediaPlayerPage` (`/media/:id`), and `TranscriptLabPanel`.
`apps/backend` runs single-port Express (`:8000`) serving the built SPA, authentication, MongoDB workspace/meeting/media/task/event records, media/transcript worker queues, and room-scoped Socket.IO application events. The Node backend owns mediasoup workers, meeting routers, and WebRTC transports; authorized clients exchange media through that SFU rather than forming peer-to-peer connections.
During online meetings, `useMeetingCapture` records isolated per-participant audio tracks in the background and uploads them automatically when the call ends for post-meeting ASR + Gemini synthesis. Live audio is sent to the server-side ASR relay when configured. Legacy mock preview routes and 1-on-1 call screens have been removed.
Generated contract types live under `apps/frontend/src/shared`; future feature-oriented reorganization should preserve those shared boundaries.

## Independence

Each Python package has its own manifest and source directory. The workspace shares a lockfile and editable package dependencies. See [uv workspaces](https://docs.astral.sh/uv/concepts/projects/workspaces/).

Team 1 can test against audio fixtures; Team 2 against transcript/context fixtures; Team 3 against proposal fixtures. Use fakes for unavailable peers rather than copying their implementation.

GPU support is required. Team 2 uses the optional PyTorch ml extra in a separate .venv-ml
environment and, when deployed, an isolated GPU worker process. Keep API, web and persistence
independent of GPU-specific imports. The initial Windows/Linux wheel profile is CUDA 12.8;
deployment hardware and batching are configuration choices.

The integrated web MVP persists users, meetings, uploaded media, tasks, calendar events, and transcript runs in MongoDB (with `proposalId` idempotency, version increments, history, and overlap checks). SQLite WAL is implemented for annotation data in `apps/labeler`.
Shared state ownership is defined in [State](STATE.md); output is defined in
[Proposals](../contracts/PROPOSALS.md).

## Reserved extension points

RAG belongs in `intelligence/adapters/retrieval/`; the context-reader port connects it to application data. Function definitions and handlers belong in `intelligence/tools/`; provider-specific message formats belong in `intelligence/adapters/llm/providers/`.

These folders are extension points, not implemented capabilities.
