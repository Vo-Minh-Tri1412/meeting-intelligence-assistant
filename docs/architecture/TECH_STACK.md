# Technology stack and runtime boundaries

Updated: 2026-11-07. Versions below follow repository manifests/lockfiles. This is an
implementation inventory, not a list of every technology proposed in the report.

| Layer | Current technology | Scope/status |
|---|---|---|
| Python environment | Python 3.12, `uv` workspace and shared lockfile | API/workers, audio, intelligence, contracts and annotation packages |
| Audio math & media | NumPy 2 / SciPy / FFmpeg | STFT/VAD, 16 kHz normalization (including headerless browser WebM), per-speaker track merging and baseline voice clustering |
| Recognition | `sherpa-onnx` 2.x / ONNX Zipformer S01+S02 | Pretrained Vietnamese ASR; optional PhoWhisper via faster-whisper/CTranslate2 |
| LLM | Google Gemini Developer API / official `google-genai` SDK | Five explicit workflows (`fast` & `deep`), structured `ProposalBatch` v0.1 JSON Schema output, native thought summaries, and `503`/`504` capacity fallback |
| ML research (GPU) | PyTorch, scikit-learn, character TF-IDF and two-head MLP | Optional isolated `.venv-ml` / CUDA 12.8 environment (GPU support required for ML training/worker); untrained baseline in MVP |
| Python service | FastAPI / Uvicorn / Pydantic (`media_job`, `transcript_job`) | Background media/transcript workers, WAV analysis API, transcript validation and local signaling endpoint |
| Web client | React 18, **JavaScript/JSX**, Vite 5 | TypeScript is used for generated transcript boundary types; the UI is not a full TS migration |
| UI styling | Tailwind CSS 3, DaisyUI 4, React Icons and Lucide | Unified 100% English Workspace, up to 6-party WebRTC Mesh `MeetingRoom`, `MediaPlayerPage`, and `TranscriptLabPanel` |
| Web service | Node.js 22.19+ (CI: 24), Express 4, Socket.IO 4, express-session | Single-port SPA + API hosting (`:8000`), auth, 6-peer signaling, media worker queue and workspace action execution |
| Web persistence | MongoDB 5.x driver | Implemented `users`, `meetings`, `media`, `tasks`, `events`, and `transcript_runs` collections |
| Session/cache | Redis 4.x client, optional | In-memory sessions are the local development fallback; restart requires login again |
| Annotation persistence | SQLite with WAL | Label/index/history store in the local annotation app |
| Shared schema | Pydantic → JSON Schema → generated TypeScript | Transcript v0.1 and Proposal v0.1 are executable and checked in CI |
| Data/artifacts | DVC / private Google Drive | Receipts/checksums, per-source sharing policy and verified meeting restore |
| Quality | Pytest, Node test runner, Ruff, Vite build, GitHub Actions | Offline checks do not require live model credentials |

## Processes and ports

| Process | Default local address | Purpose |
|---|---|---|
| Node/Express + Socket.IO | `http://localhost:8000` | Single-port web host (built React SPA + REST APIs + 6-peer WebRTC signaling); paired with `scripts/start_public_host.ps1` for public HTTPS tunneling |
| React/Vite | `http://localhost:3000` | Optional hot-reload frontend dev server talking to Express `:8000` |
| Python/FastAPI | `http://127.0.0.1:8001` | Standalone HTTP WAV-analysis API (`/api/meetings/{id}/analyze-audio`, `/api/health`) |
| Annotation Studio | `http://127.0.0.1:8765` | Human/AI conversation labeling |

The Node backend reads the repository-root `.env`, independently of its launch directory.
MongoDB is needed for web accounts, meetings, media, tasks, and events. Redis is optional in local development.
During online meetings (`/meet/:id`), `useMeetingCapture` records isolated per-participant microphone streams in the background and uploads them automatically when the call ends for per-speaker ASR and Gemini `deep` synthesis (`1000ms` audio-chunk hooks are reserved for future live mid-meeting ML routing).

## Architecture decisions versus implementation

The October decision pass proposed SQLite for a future single-backend task/calendar workspace.
The integrated web MVP uses MongoDB (`users`, `meetings`, `media`, `tasks`, `events`, `transcript_runs`) for owner-isolated workspace persistence and human-approved proposal application, while Annotation Studio uses SQLite WAL. Live streaming ML routing (with isolated GPU worker execution) and neural single-track diarization remain post-MVP milestones.

Redis is not a second durable source of truth. The Python and Node services have distinct
responsibilities and ports; neither is a drop-in substitute for the other.

## Repository paths

`apps/frontend` and `apps/backend` are the web applications. CI, npm commands and schema
generation use those paths. `apps/api` remains the Python composition layer and `apps/labeler`
the annotation tool. Module-owned algorithms live in `packages/`; real payloads belong in
`data/`, `artifacts/` or `runtime/` according to the DVC workflow.

See [implementation status](IMPLEMENTATION_STATUS.md) for actual LLM features, tool counts,
mock UI boundaries and outstanding work. Historical report prose is not an execution result.
