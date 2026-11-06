# Technology stack and runtime boundaries

Updated: 2026-11-06. Versions below follow repository manifests/lockfiles. This is an
implementation inventory, not a list of every technology proposed in the report.

| Layer | Current technology | Scope/status |
|---|---|---|
| Python environment | Python 3.12, `uv` workspace and shared lockfile | API, audio, intelligence, contracts and annotation packages |
| Audio math | NumPy 2 / SciPy | STFT/VAD, channel conversion and phase-aligned resampling |
| Recognition | `sherpa-onnx` 2.x / ONNX Zipformer S01+S02 | CPU-capable pretrained Vietnamese ASR; optional PhoWhisper via faster-whisper/CTranslate2 |
| LLM | Google Gemini Developer API / official `google-genai` SDK | Four explicit workflows including optional source curation, manual fast/deep profiles; no execution tools |
| ML research | PyTorch, scikit-learn, character TF-IDF and two-head MLP | Optional ML/CUDA environment; untrained baseline |
| Python service | FastAPI / Uvicorn / Pydantic | WAV analysis, transcript validation, local test UI and separate signaling endpoint |
| Web client | React 18, **JavaScript/JSX**, Vite 5 | TypeScript is used for generated boundary types; the UI is not a completed TS migration |
| UI styling | Tailwind CSS 3, DaisyUI 4, React Icons and Lucide | Workspace, two-party meeting prototype and mock calendar/history/media/AI previews |
| Web service | Node.js 22.19+ (CI: 24), Express 4, Socket.IO 4, express-session | Authentication, meeting records, chat and WebRTC signaling |
| Web persistence | MongoDB 5.x driver | Implemented prototype users/meeting/call-history data |
| Session/cache | Redis 4.x client, optional | In-memory sessions are the local development fallback; restart requires login again |
| Annotation persistence | SQLite with WAL | Label/index/history store in the local annotation app |
| Shared schema | Pydantic → JSON Schema → generated TypeScript | Transcript v0.1 is executable; proposal v0.1 remains a design |
| Data/artifacts | DVC / private Google Drive | Receipts/checksums, per-source sharing policy and verified meeting restore |
| Quality | Pytest, Node test runner, Ruff, Vite build, GitHub Actions | Offline checks do not require live model credentials |

## Processes and ports

| Process | Default local address | Purpose |
|---|---|---|
| React/Vite | `http://localhost:3000` | Default mock calendar; `/workspace` for backend-connected meetings |
| Node/Express + Socket.IO | `http://localhost:8000` | Web authentication, records and signaling |
| Python/FastAPI | `http://127.0.0.1:8001` | Audio-analysis API and `/audio-demo` test screen |
| Annotation Studio | `http://127.0.0.1:8765` | Human/AI conversation labeling |

The Node backend reads the repository-root `.env`, independently of its launch directory.
MongoDB is needed for web accounts/meetings. Redis is optional in local development.
Python audio analysis uses local ASR models and only needs Gemini credentials for its opt-in LLM step.
The browser call currently sends media peer-to-peer; its microphone stream is not forwarded to ASR.

## Architecture decisions versus implementation

The October decision pass proposed SQLite for a future single-backend task/calendar workspace.
The implemented web prototype uses MongoDB for accounts and meeting/call records; annotation
uses SQLite. A task/calendar persistence adapter is still absent, so neither the old SQLite
proposal nor the report's PostgreSQL suggestion should be presented as a working application store.

Redis is not a second durable source of truth. The Python and Node services have distinct
responsibilities and ports; neither is a drop-in substitute for the other.

## Repository paths

`apps/frontend` and `apps/backend` are the web applications. CI, npm commands and schema
generation use those paths. `apps/api` remains the Python composition layer and `apps/labeler`
the annotation tool. Module-owned algorithms live in `packages/`; real payloads belong in
`data/`, `artifacts/` or `runtime/` according to the DVC workflow.

See [implementation status](IMPLEMENTATION_STATUS.md) for actual LLM features, tool counts,
mock UI boundaries and outstanding work. Historical report prose is not an execution result.
