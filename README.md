# Meeting Intelligence Assistant

A Computational Thinking project organized into three teams of two people.

**Status:** a local WAV MVP connects VAD, S01/S02 ASR, the shared transcript contract
and an explicit Gemini call. Start with the [audio runbook](packages/audio/docs/RUNBOOK.md).
The annotation studio and untrained PyTorch router are also available. Live browser
microphone ingestion, automatic ML routing, diarization and validated task/calendar
application remain future work.

The `/audio-demo` UI is for integration testing only, not the official product interface.

## Ownership

| Team | Responsibilities | Primary paths |
|---|---|---|
| 1 | Live audio processing and timestamped, speaker-labelled transcripts | `packages/audio/` |
| 2 | Text processing, ML call gating, model/effort selection, LLM extraction and retrieval/tool integration | `packages/intelligence/`, `experiments/` |
| 3 | Projects, members, tasks, calendars, persistence, API integration and web UI | `packages/workspace/`, `apps/` |
| All | Shared contracts and integration acceptance | `packages/contracts/`, `tests/contracts/`, `tests/integration/` |

## Read first

[Documentation map](docs/README.md) · [Team members](docs/TEAM.md) · [Shared DVC data](docs/data/DATA_MANAGEMENT.md)

- [Architecture and folder boundaries](docs/architecture/SYSTEM.md)
- [Accepted decisions](docs/decisions/PROJECT.md)
- [Required transcript data](docs/contracts/TRANSCRIPT.md)
- [Canonical proposals](docs/contracts/PROPOSALS.md)
- [State, checkpoints and context](packages/intelligence/docs/context/STATE_AND_CONTEXT.md)
- [Two-model routing, effort and function calling](packages/intelligence/docs/llm/ROUTING.md)
- [Development and Git workflow](docs/development/WORKFLOW.md)

## Set up

Requirements: [uv](https://docs.astral.sh/uv/) and Node.js 22.19+ (Node 24 LTS recommended). The project uses a uv-managed Python 3.12 environment; your global Python installation is not changed.

```powershell
uv sync --locked
npm --prefix apps/web ci
Copy-Item .env.example .env
```

No model credentials are necessary to check the environment. The standalone terminal agent
requires `GEMINI_API_KEY` in `.env`; start it with `uv run --locked meeting-agent`.

The local [conversation annotation IDE](apps/labeler/README.md) labels transcript positions
as `non / fast / deep`, distinguishes Human/AI provenance and creates local DVC snapshots.
Start it with `uv run --locked --group data meeting-labeler --import-data` and open
`http://127.0.0.1:8765`. No training is started by the IDE.

Run the API and web dev server in separate terminals:

```powershell
uv run uvicorn meeting_api.main:app --reload --host 127.0.0.1 --port 8000
npm --prefix apps/web run dev
```

The imported React/WebRTC frontend uses port 3000 and its Node backend conventions.
The Python WAV MVP runs independently at `http://127.0.0.1:8001/audio-demo` using the audio runbook.

## Verify

```powershell
uv run pytest
uv run ruff check .
uv run python scripts/export_contracts.py --check
npm --prefix apps/web run contracts:check
npm --prefix apps/web run build
```

Team 2 uses PyTorch through an optional ML/GPU environment; the web app uses React/Vite. SQLite is the accepted single-backend MVP database, not an implemented adapter.

Use `.env` to configure the two distinct LLM profiles: fast/low effort and deep/high effort.
The terminal starter and WAV flow use configurable Gemini defaults and select profiles manually.
The WAV API invokes Gemini only when explicitly requested; the ML gate has not been trained.

Existing learning-book and course-reference materials remain local and are excluded from this repository. Empty directories use `.gitkeep` to preserve the architectural layout.
