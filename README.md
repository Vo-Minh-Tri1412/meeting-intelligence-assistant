# Meeting Intelligence Assistant

A Computational Thinking project organized into three teams of two people.

**Status:** architecture and development environment foundation. The repository does not yet implement live ASR, a trained ML router, an LLM provider, RAG, tool execution, calendar updates, or the meeting UI. The API health endpoint and web shell are environment checks.

## Ownership

| Team | Responsibilities | Primary paths |
|---|---|---|
| 1 | Live audio processing and timestamped, speaker-labelled transcripts | `packages/audio/` |
| 2 | Text processing, ML call gating, model/effort selection, LLM extraction and retrieval/tool integration | `packages/intelligence/`, `experiments/` |
| 3 | Projects, members, tasks, calendars, persistence, API integration and web UI | `packages/workspace/`, `apps/` |
| All | Shared contracts and integration acceptance | `packages/contracts/`, `tests/contracts/`, `tests/integration/` |

## Read first

- [Architecture and folder boundaries](docs/ARCHITECTURE.md)
- [Confirmed decisions and open questions](docs/DECISIONS.md)
- [Required transcript data](docs/TRANSCRIPT_CONTRACT.md)
- [State, checkpoints and context](docs/STATE_AND_CONTEXT.md)
- [Two-model routing, effort and function calling](docs/LLM_ROUTING.md)
- [Development and Git workflow](docs/DEVELOPMENT.md)

## Set up

Requirements: [uv](https://docs.astral.sh/uv/) and Node.js 22.19+ (Node 24 LTS recommended). The project uses a uv-managed Python 3.12 environment; your global Python installation is not changed.

```powershell
uv sync --locked
npm --prefix apps/web ci
Copy-Item .env.example .env
```

No model credentials are necessary to check the environment.

Run the API and web dev server in separate terminals:

```powershell
uv run uvicorn meeting_api.main:app --reload --host 127.0.0.1 --port 8000
npm --prefix apps/web run dev
```

The web shell runs on port 5174 and proxies `/api` to port 8000.

## Verify

```powershell
uv run pytest
uv run ruff check .
uv run python scripts/export_contracts.py --check
npm --prefix apps/web run contracts:check
npm --prefix apps/web run build
```

Use `.env` to configure the two distinct LLM profiles: fast/low effort and deep/high effort. Provider and model IDs remain unselected; no external inference happens in this foundation.

Existing learning-book and course-reference materials remain local and are excluded from this repository. Empty directories use `.gitkeep` to preserve the architectural layout.
