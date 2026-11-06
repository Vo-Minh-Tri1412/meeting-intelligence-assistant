<p align="center">
  <img src="docs/assets/banner.svg" alt="Meeting Intelligence Assistant — Vietnamese audio, explicit AI calls and versioned evidence" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant/actions/workflows/foundation.yml"><img src="https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant/actions/workflows/foundation.yml/badge.svg?branch=main" alt="Foundation checks" /></a>
  <img src="https://img.shields.io/badge/status-research_MVP-C79D53?style=flat-square" alt="Research MVP" />
  <img src="https://img.shields.io/badge/AI_calls-explicit_opt--in-26856A?style=flat-square" alt="Explicit opt-in AI calls" />
  <img src="https://img.shields.io/badge/data-DVC_versioned-9C526F?style=flat-square" alt="DVC-versioned data" />
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#interface-preview">Interface</a> ·
  <a href="#technology-stack">Tech stack</a> ·
  <a href="#llm-capabilities">LLM capabilities</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

A Vietnamese-first meeting assistant research MVP: turn recorded audio into versioned
transcript evidence, request Gemini analysis, and prepare reviewed data for an ML router.
The web prototype adds account/meeting management, two-party WebRTC and chat.

> [!IMPORTANT]
> The working audio flow is **WAV → VAD/ASR → shared transcript → explicit Gemini analysis**.
> `/audio-demo` is an **integration test UI**. Browser-call audio is not yet connected to ASR;
> automatic ML routing and task/calendar execution remain future work.

## What works today

| Capability | Status | Entry point |
|---|---|---|
| Full WAV processing | Implemented; bounded blocks, one timeline, configurable upload budget | [Audio runbook](packages/audio/docs/RUNBOOK.md) |
| Gemini chat and transcript interpretation | Implemented; manually selected fast/deep profiles | `meeting-agent` |
| Optional Gemini analysis after ASR | Implemented; preserves transcript on provider failure | `/audio-demo`, audio API and CLI |
| Human/AI conversation annotation | Implemented; `non / fast / deep`, provenance and immutable exports | [Annotation Studio](apps/labeler/README.md) |
| Web workspace and video rooms | Two-party prototype; MongoDB records and Socket.IO signaling | [Frontend](apps/frontend/README.md) · [Backend](apps/backend/README.md) |
| Video/audio upload and media analysis | Authenticated persistent uploads, FFmpeg, ASR and optional Gemini; real job states | `/workspace`, `/history?tab=uploads`, `/media/:id` |
| Calendar and online meeting AI preview | Mock records and local edits | `/calendar`, `/meeting/:id` |
| Router training preparation | Implemented; PyTorch baseline is **untrained** | [ML workflow](packages/intelligence/docs/ml/README.md) |
| Task/calendar tools, RAG and automatic routing | Designed; execution/integration pending | [Implementation status](docs/architecture/IMPLEMENTATION_STATUS.md) |

The 21-minute Vietnamese fixture has completed file processing. Its recognition output
remains fragmented; no WER or task-extraction accuracy is claimed without reviewed references.
See the [verification record](packages/audio/docs/FULL_MEETING_TEST.md).

## Interface preview

**Calendar and history preview** — current UI with explicit mock-data status.

![Calendar interface with demo events](docs/assets/pr12-calendar-preview.png)

<details>
<summary><strong>History and AI panel</strong> — expand preview</summary>

These pages use built-in fixtures. Analysis progress and task/calendar approval are visual
simulations; they do not call Gemini or persist approved changes.

![Meeting history preview](docs/assets/pr12-history-preview.png)

![Meeting preview with AI transcript panel](docs/assets/pr12-ai-panel-preview.png)

</details>

**Backend-connected workspace prototype** — fictional meeting/account responses in this capture.

![Workspace interface with meeting records](docs/assets/pr12-workspace-preview.png)

<details>
<summary><strong>Two-party meeting room</strong> — expand preview</summary>

The media tiles below are synthetic preview streams. This screenshot illustrates the UI,
not a claim that a physical-device call or live ASR integration was tested.

![Two-party meeting-room interface](docs/assets/pr12-meeting-preview.png)

</details>

<details>
<summary><strong>WAV integration test screen</strong> — expand preview</summary>

The test screen exercises audio analysis independently of the browser meeting room.
Screenshot transcript/assistant values are fictional fixtures; actual-run evidence is linked above.

![WAV analysis integration test interface](docs/assets/wav-integration-test.png)

</details>

Screenshot sources and fixture boundaries: [asset provenance](docs/assets/README.md).

## Technology stack

<p>
  <img src="https://img.shields.io/badge/Python-3.12-3776AB?style=for-the-badge&amp;logo=python&amp;logoColor=white" alt="Python 3.12" />
  <img src="https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&amp;logo=fastapi&amp;logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/PyTorch-EE4C2C?style=for-the-badge&amp;logo=pytorch&amp;logoColor=white" alt="PyTorch" />
  <img src="https://img.shields.io/badge/Gemini_API-8E75B2?style=for-the-badge&amp;logo=googlegemini&amp;logoColor=white" alt="Gemini API" />
  <img src="https://img.shields.io/badge/React-18-263947?style=for-the-badge&amp;logo=react&amp;logoColor=61DAFB" alt="React 18" />
  <img src="https://img.shields.io/badge/Vite-5-646CFF?style=for-the-badge&amp;logo=vite&amp;logoColor=white" alt="Vite 5" />
  <img src="https://img.shields.io/badge/MongoDB-116149?style=for-the-badge&amp;logo=mongodb&amp;logoColor=white" alt="MongoDB" />
  <img src="https://img.shields.io/badge/DVC-945DD6?style=for-the-badge&amp;logo=dvc&amp;logoColor=white" alt="DVC" />
</p>

| Layer | Technology | Current role |
|---|---|---|
| Audio | NumPy, SciPy, sherpa-onnx / Zipformer; optional PhoWhisper | VAD, normalization, streaming/offline ASR |
| Intelligence | Google `google-genai` SDK | Explicit chat, audio analysis and annotation suggestions |
| ML | PyTorch, scikit-learn, TF-IDF/two-head MLP | Optional research/training environment; no trained router |
| Python API | FastAPI, Uvicorn, Pydantic | Audio composition and shared transcript validation |
| Web UI | React **JavaScript/JSX**, Vite, Tailwind CSS, DaisyUI | Workspace and two-party meeting prototype |
| Web backend | Node.js, Express, Socket.IO, MongoDB | Accounts, meeting records, sessions and signaling |
| Storage | MongoDB for web records; SQLite WAL for annotation; optional Redis | Distinct stores with distinct ownership |
| Data & quality | uv, DVC/Google Drive, Pytest, Node test runner, Ruff, GitHub Actions | Locked dependencies, reproducible artifacts and checks |

TypeScript is generated for boundary contracts; the React app is not a completed TypeScript
migration. The old SQLite workspace plan and the report's PostgreSQL suggestion are not
implemented task/calendar stores. [Full stack and process boundaries →](docs/architecture/TECH_STACK.md)

## LLM capabilities

**4 invocation workflows · 2 manual profiles · 0 executable task/calendar tools.**

1. **Chat / text transcript:** interactive CLI or one UTF-8 transcript request.
2. **Audio analysis:** finalized WAV transcript followed by an optional Gemini request.
   HTTP, CLI and test UI share this use case.
3. **Annotation suggestions:** structured `non / fast / deep` plus reason, using dialogue only
   through the selected anchor, dual confidence scores, evidence and a context snapshot.
   Missing/low confidence enters the review queue. Human confirmation takes over provenance.
4. **Source curation judge:** optional isolated full-conversation evaluation after local PII
   checks, followed by deterministic gates and deduplication. The CLI defaults to offline mode.

Fast uses low thinking effort; deep uses high effort. Model IDs, keys and budgets are configured
in `.env`. Profile selection is manual, and provider availability/quota remains account-specific.

Six operations are defined in the proposal **design**: create/update/cancel a task or event.
Their validators, tool handlers and approved persistence path are not implemented. The online meeting AI panel uses mock data. Uploaded media uses real transcript and Gemini results in `/media/:id`.
The backend-connected `/meet/:id` WebRTC room has no live ASR/Gemini panel connection.
[Detailed capability matrix →](docs/architecture/IMPLEMENTATION_STATUS.md)

## Architecture at a glance

```mermaid
flowchart LR
  WAV[WAV file] --> API[Python API / CLI]
  API --> ASR[VAD + S01 / S02]
  ASR --> SEG[Versioned transcript]
  SEG -->|Explicit opt-in| GEM[Gemini fast / deep]
  GEM --> TEXT[Assistant text + evidence]
  WEB[React workspace] <--> NODE[Node + Socket.IO]
  NODE <--> MONGO[(MongoDB)]
  WEB <-->|WebRTC media| PEER[Second browser]
  IDE[Annotation Studio] --> LABELS[(SQLite labels + history)]
  IDE -->|Explicit suggestion| GEM
  classDef core fill:#e5f4ee,stroke:#298363,color:#183c30;
  classDef model fill:#f5edda,stroke:#b38a40,color:#493b21;
  classDef web fill:#e8ecfa,stroke:#6874b1,color:#26304b;
  class API,ASR,SEG,IDE core;
  class GEM,TEXT model;
  class WEB,NODE,PEER web;
```

Browser WebRTC media currently stays between peers. Forwarding PCM into the Python audio
pipeline, diarization and durable proposal review/application are separate integration work.

## Quick start

**Requirements:** uv, Python 3.12, Node.js 22.19+ (CI uses 24). MongoDB is required for the web
prototype. Redis is optional for local development. FFmpeg/Node are used by recording acquisition.

### 1. Audio + Gemini test flow

```powershell
uv sync --locked --all-packages --extra asr --group data
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
uv run --no-sync python scripts/fetch_audio_artifacts.py
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

Open **http://127.0.0.1:8001/audio-demo**. Add `GEMINI_API_KEY` to the ignored `.env` to enable
the explicit AI step. The UI is for integration testing only. File duration is not capped by
default; the upload budget is configurable and defaults to 2 GiB.

```powershell
uv run --no-sync meeting-agent
uv run --no-sync meeting-audio-demo data/raw/asr/sherpa_demo/test_wavs/0.wav --invoke-llm --profile fast
```

### 2. Web workspace and video rooms

With MongoDB running, use two terminals:

```powershell
npm --prefix apps/backend ci
npm --prefix apps/backend start
```

```powershell
npm --prefix apps/frontend ci
npm --prefix apps/frontend run dev
```

Open **http://localhost:3000** for the mock calendar preview, or **http://localhost:3000/workspace**
for the backend-connected prototype. The Node service listens on **8000** and reads the root `.env`.
Use a local session secret and configure MongoDB/CORS values from `.env.example`.
The current room design supports **two connected participants**, plus chat and mic/camera controls.

### 3. Conversation annotation

```powershell
uv run --no-sync meeting-labeler --import-data
```

Open **http://127.0.0.1:8765** after acquiring the desired registered corpora.
See the [studio guide](apps/labeler/README.md) for imports, Human/AI provenance and exports.

## Data and evaluation

Git contains code, documentation and DVC pointers. Recording/model/annotation payloads and
credentials remain outside Git. The full Vietnamese meeting fixture is backed up in the
private Drive remote and has passed a fresh-cache restore with matching hashes.

- [DVC setup and sharing](docs/data/DATA_MANAGEMENT.md)
- [Meeting video, automatic subtitles and derived WAV](docs/data/MEETING_TEST_RECORDINGS.md)
- [Intelligence dataset registry](docs/data/INTELLIGENCE_DATASETS.md)
- [Curation and confidence verification](docs/data/CURATION.md)
- [Full-file test evidence and recognition limitations](packages/audio/docs/FULL_MEETING_TEST.md)

Automatic captions are not human ground truth. The ML trainer requires reviewed data and an
explicit execution flag; normal setup, UI use and CI do not start training.

## Verify locally

```powershell
uv run --no-sync pytest
uv run --no-sync ruff check .
uv run --no-sync python scripts/export_contracts.py --check
uv run --no-sync python scripts/check_git_data.py
uv run --no-sync python scripts/check_repository_layout.py
npm --prefix apps/frontend run contracts:check
npm --prefix apps/frontend run build
npm --prefix apps/backend test
```

## Repository map

```text
apps/        frontend · backend · api · labeler
packages/    audio · intelligence · workspace · contracts
configs/     non-secret model, dataset and annotation policies
data/        raw, processed and annotation payloads behind DVC
artifacts/   pretrained/model bundles behind DVC
runtime/     local uploads, SQLite state, logs and run results
evaluation/  reproducible evaluation runners
docs/        architecture, stack/status, data workflow and CT report
```

Three pairs own audio/ASR, ML/LLM and workspace/web integration. All teams share the contracts
and acceptance checks. [Team and assignments →](docs/TEAM.md)

**Read next:** [documentation map](docs/README.md) · [current stack](docs/architecture/TECH_STACK.md) ·
[implementation status](docs/architecture/IMPLEMENTATION_STATUS.md) · [CT report](docs/W2-Concept/README.md)
