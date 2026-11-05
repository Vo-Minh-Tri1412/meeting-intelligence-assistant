# API

This area follows the [architecture](../../docs/architecture/SYSTEM.md) and [development workflow](../../docs/development/WORKFLOW.md).

The API exposes `/api/health`, the WAV analysis MVP and existing in-memory WebRTC
signaling at `/api/ws/{room_id}`. Signaling forwards offers, answers, ICE candidates
and chat; it does not transport microphone PCM to ASR.

Start it from the repository root with:

```powershell
uv sync --locked --all-packages --extra asr --group data
uv run --no-sync python scripts/fetch_audio_artifacts.py
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

Rooms are held in memory and are intended for local development. A production
deployment should use a durable signaling/session layer and configure TURN
servers for reliable connectivity across networks.

Open `http://127.0.0.1:8001/audio-demo` to upload a WAV. The underlying endpoint is
`POST /api/meetings/{meeting_id}/analyze-audio`, accepting PCM 16-bit WAV bytes with
`Content-Type: audio/wav`. `invoke_llm=false` by default; `profile=fast|deep` and
timezone-aware `meeting_started_at` are optional query parameters.

Full meetings are read in bounded WAV blocks, using one ASR session and source timeline.
Uploads spool to temporary files instead of being held entirely in RAM. The default
upload budget is 2 GiB, with no fixed duration cutoff; `/api/audio-limits` exposes the
configured budgets used by the demo UI. CLI inputs are read directly from their path.

The `/audio-demo` UI is only an integration test harness, added during PR
normalization. It is not the official product interface.

The response preserves successful transcripts when Gemini fails. See the
[audio runbook](../../packages/audio/docs/RUNBOOK.md) for formats, DVC/model setup,
CLI, transcript revisions, error handling and current limits. Health reports
implemented/configured capabilities without loading or certifying native models.
