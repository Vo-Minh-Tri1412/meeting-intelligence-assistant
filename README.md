<p align="center">
  <img src="docs/assets/banner.svg" alt="Meeting Intelligence Assistant — Vietnamese audio, post-meeting AI synthesis and versioned evidence" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant/actions/workflows/foundation.yml"><img src="https://github.com/Vo-Minh-Tri1412/meeting-intelligence-assistant/actions/workflows/foundation.yml/badge.svg?branch=main" alt="Foundation checks" /></a>
  <img src="https://img.shields.io/badge/status-integrated_MVP-26856A?style=flat-square" alt="Integrated MVP" />
  <img src="https://img.shields.io/badge/meeting_rooms-up_to_6_peers-3B66B0?style=flat-square" alt="Up to 6 WebRTC peers" />
  <img src="https://img.shields.io/badge/data-DVC_versioned-9C526F?style=flat-square" alt="DVC-versioned data" />
</p>

<p align="center">
  <a href="#product-flows">Product flows</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#technology-stack">Tech stack</a> ·
  <a href="#llm-capabilities">LLM capabilities</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

A Vietnamese-first **Meeting Intelligence Assistant MVP**: host online WebRTC meetings (up to 6 participants) or upload recorded media, turn speech into versioned transcript evidence via local ONNX Zipformer ASR, synthesize post-meeting plans and structured action proposals with Gemini, and approve tasks/events into a persistent workspace while preparing reviewed data for the GPU-backed PyTorch ML router.

> [!IMPORTANT]
> The web interface supports English and Vietnamese. New meetings use MultiTrack, with live transcription and optional AI proposals, recaps and project advice. In-room AI output for new meetings uses the host's saved language at creation. Local ASR preserves the original speech text for citations.

## Product flows

1. **Online meeting (`/meet/:meetingId`)**
   - Up to six people can join a WebRTC mesh room with password or project admission and in-call chat.
   - MultiTrack records each granted local mic after consent. Live speech continues through WebRTC if recording fails, and the room reports a possible gap in the transcript.
   - The host can end the call for everyone and review the MultiTrack results. Existing Legacy rooms retain their upload and post-meeting analysis flow.
2. **Media Upload (`/workspace` → `/media/:mediaId`) — Pre-Recorded File Analysis:**
   - Streams authenticated video/audio files (`mp4`, `webm`, `mov`, `mp3`, `wav`, `m4a`, `ogg`, `flac` up to 2 GiB) through FFmpeg 16 kHz normalization, VAD/S01/S02 ASR, and Gemini structured synthesis.
   - **ASR-owned speaker attribution:** Speaker differentiation belongs strictly to Module 1 (ASR) before passing canonical `TranscriptSegment[]` to Module 2 (LLM). Single-file uploads support an optional `expectedSpeakers` hint with baseline acoustic voice clustering (`cluster_speakers_from_wav`); full neural speaker diarization remains post-MVP ASR work.


## What works today

| Capability | Status | Entry point |
|---|---|---|
| Online WebRTC rooms (up to 6 peers) | MultiTrack for new rooms, with speaking grants and local mic capture; Legacy for existing rooms | `/workspace?view=meetings`, `/meet/:id` |
| Video/audio upload and media analysis | Implemented; FFmpeg (including headerless browser WebM), ASR, synced player, AI retry and proposal review | `/workspace?view=uploads`, `/media/:id` |
| Structured Gemini plan & 6 workspace actions | Implemented; `ProposalBatch` v0.1 JSON Schema, thought summary, `503`/`504` fallback, and human-approved MongoDB `tasks`/`events` | `/workspace?view=tasks`, `/workspace?view=schedule`, `/actions/*` |
| Self-hosted HTTPS deployment | Implemented; single-port Express (`:8000`) + 1-command Cloudflare HTTPS tunnel | `scripts/start_public_host.ps1` |
| Full WAV processing | Implemented; bounded blocks, one timeline, configurable upload budget | [Audio runbook](packages/audio/docs/RUNBOOK.md) |
| Gemini CLI chat | Implemented; manually selected `fast`/`deep` profiles | `meeting-agent` |
| Human/AI conversation annotation | Implemented; `non / fast / deep`, provenance and immutable exports | [Annotation Studio](apps/labeler/README.md) |
| ML router baseline | Local CPU model trained and integrated with the live backend in observe mode. Active routing requires a qualified live-window bundle. | [ML workflow](packages/intelligence/docs/ml/README.md) |
| Live AI and project history | Optional live proposals, recap and project advice. Shared context includes earlier meeting summaries when every participant can read them. | [Backend setup](apps/backend/README.md) |

The 21-minute Vietnamese fixture has completed file processing. Its recognition output
remains fragmented; no WER or task-extraction accuracy is claimed without reviewed references.
See the [verification record](packages/audio/docs/FULL_MEETING_TEST.md).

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
| Audio (Module 1) | NumPy, SciPy, sherpa-onnx / Zipformer, FFmpeg; optional PhoWhisper | VAD, 16 kHz normalization, streaming/offline ASR, per-speaker track merging and baseline voice clustering |
| Intelligence (Module 2) | Google `google-genai` SDK + Pydantic v2 | Structured `ProposalBatch` v0.1 synthesis, thought summaries, CLI chat and annotation suggestions |
| ML | PyTorch, scikit-learn, TF-IDF/two-head MLP | Isolated ML environment with CPU baseline training and worker inference |
| Python API & workers | FastAPI, Uvicorn, Pydantic (`media_job`, `transcript_job`) | Background media/transcript workers, HTTP WAV analysis and shared contract validation |
| Web UI | React **JavaScript/JSX**, Vite, Tailwind CSS, DaisyUI | English and Vietnamese workspace, WebRTC rooms and media player |
| Web backend (Module 3) | Node.js, Express, Socket.IO, MongoDB | Single-port hosting (`:8000`), auth, 6-peer signaling, media queue and approved action execution |
| Storage | MongoDB for web workspace; SQLite WAL for annotation; optional Redis | Owner-isolated tasks, events, media, meetings and label history |
| Data & quality | uv, DVC/Google Drive, Pytest, Node test runner, Ruff, GitHub Actions | Locked dependencies, reproducible artifacts and checks |

TypeScript is generated for transcript boundary contracts; the React app is not a full TypeScript migration. [Full stack and process boundaries →](docs/architecture/TECH_STACK.md)

## LLM capabilities

**5 invocation workflows · 2 reasoning profiles (`fast` / `deep`) · 6 human-approved workspace operations.**

1. **Structured meeting & media synthesis (`GeminiProposalAnalyzer`):** Consumes canonical `TranscriptSegment[]` + `meeting_started_at` + `workspace_context`, returning thought summaries and validated `ProposalBatch` v0.1 drafts (`503`/`504` capacity fallback from `deep` to `fast` HIGH thinking).
2. **Transcript worker (`transcript_job`):** Runs `GeminiProposalAnalyzer` directly on timestamped speaker text without ASR wait.
3. **Chat / text transcript (`meeting-agent`):** Interactive CLI or single UTF-8 transcript request.
4. **Annotation suggestions (`apps/labeler`):** Structured `non / fast / deep` plus reason, dual confidence scores, evidence and Human provenance takeover.
5. **Source curation judge:** Optional isolated full-conversation evaluation after local PII checks and deterministic gates.

Six canonical operations (`create_task`, `update_task`, `cancel_task`, `create_event`, `update_event`, `cancel_event`) are validated deterministically (`validator.py`) and persisted in MongoDB only after explicit human approval (`POST /actions/proposals/apply`), enforcing `proposalId` idempotency, `version` increments, `end > start` ordering, and overlapping-event confirmation.
[Detailed capability matrix →](docs/architecture/IMPLEMENTATION_STATUS.md)

## Architecture at a glance

```mermaid
flowchart LR
  MEET["6-Peer WebRTC Meeting\n(auto per-speaker capture)"] -->|On call end| NODE[Node + Socket.IO :8000]
  UP[Media Upload] --> NODE
  NODE --> JOB[Python media_job + FFmpeg]
  JOB --> ASR[VAD + S01 / S02 + Speaker Attribution]
  ASR --> SEG[TranscriptSegment v0.1]
  SEG --> GEM[Gemini fast / deep]
  GEM --> VAL[ProposalBatch v0.1 Validator]
  VAL -->|Human approval| NODE
  NODE <--> MONGO[(MongoDB: users · meets · media · tasks · events)]
  IDE[Annotation Studio] --> LABELS[(SQLite labels + history)]
  IDE -->|Explicit suggestion| GEM
  classDef core fill:#e5f4ee,stroke:#298363,color:#183c30;
  classDef model fill:#f5edda,stroke:#b38a40,color:#493b21;
  classDef web fill:#e8ecfa,stroke:#6874b1,color:#26304b;
  class JOB,ASR,SEG,IDE core;
  class GEM,VAL model;
  class MEET,UP,NODE,MONGO web;
```

## Quick start

**Requirements:** `uv`, Python 3.12, Node.js 22.19+ (CI uses 24), FFmpeg/FFprobe on `PATH`, and MongoDB on `127.0.0.1:27017` (Redis optional). GPU (CUDA 12.8) is required for the optional `.venv-ml` PyTorch router environment.

### 1. Environment & ASR model setup

```powershell
uv sync --locked --all-packages --extra asr --group data
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
uv run --no-sync python scripts/fetch_audio_artifacts.py
```

Add `GEMINI_API_KEY` to the gitignored `.env` to enable Gemini synthesis. Standalone CLI / HTTP audio checks are also available:

```powershell
uv run --no-sync meeting-agent --check
uv run --no-sync meeting-audio-demo data/raw/asr/sherpa_demo/test_wavs/0.wav --invoke-llm --profile fast
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

### 2. Web workspace, 6-peer video rooms & public HTTPS tunnel

With MongoDB running:

```powershell
npm --prefix apps/backend ci
npm --prefix apps/frontend ci
npm --prefix apps/frontend run build
npm --prefix apps/backend start
```

Open **http://localhost:8000/workspace** (single-port Express serving the built React SPA, REST APIs, and Socket.IO). For hot-reload frontend development, also run `npm --prefix apps/frontend run dev` on **http://localhost:3000**. To expose an instant HTTPS URL so up to 6 teammates on separate devices can join with browser microphone/camera permissions:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start_public_host.ps1
```

For local smoke testing without MongoDB, run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start_public_host.ps1 -FixtureMode
```

Fixture mode uses in-memory sample accounts and a MultiTrack meeting, listens only on `127.0.0.1`, and does not open a public tunnel because its credentials are intentionally predictable.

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
