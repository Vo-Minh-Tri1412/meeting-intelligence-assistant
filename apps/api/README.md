# API

This area follows the [architecture](../../docs/architecture/SYSTEM.md) and [development workflow](../../docs/development/WORKFLOW.md).

The API exposes `/api/health`, the WAV analysis endpoint (`POST /api/meetings/{meeting_id}/analyze-audio`), existing in-memory WebRTC signaling at `/api/ws/{room_id}`, and the CLI workers invoked by the Node web backend (`meeting_api.media_job` and `meeting_api.transcript_job`). Signaling on `/api/ws/{room_id}` does not transport microphone PCM to ASR.

Start it from the repository root with:

```powershell
uv sync --locked --all-packages --extra asr --group data
uv run --no-sync python scripts/fetch_audio_artifacts.py
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

Rooms are held in memory and are intended for local development. A production
deployment should use a durable signaling/session layer and configure TURN
servers for reliable connectivity across networks.

Send PCM 16-bit WAV bytes to `POST /api/meetings/{meeting_id}/analyze-audio` with `Content-Type: audio/wav` (or run `uv run --no-sync meeting-audio-demo <path.wav>`). `invoke_llm=false` by default; `profile=fast|deep` and timezone-aware `meeting_started_at` are optional query parameters.

Full meetings are read in bounded WAV blocks, using one ASR session and source timeline.
Uploads spool to temporary files instead of being held entirely in RAM. The default
upload budget is 2 GiB, with no fixed duration cutoff; `/api/audio-limits` exposes the
configured budgets. CLI inputs are read directly from their path. For web uploads and multi-track online meetings, `meeting_api.media_job` normalizes media (including headerless browser WebM) via FFmpeg, runs Module 1 speaker attribution (`speaker_attribution.py`), and invokes `GeminiProposalAnalyzer`.

The response preserves successful transcripts when Gemini fails. See the
[audio runbook](../../packages/audio/docs/RUNBOOK.md) for formats, DVC/model setup,
CLI, transcript revisions, error handling and current limits. Health reports
implemented/configured capabilities without loading or certifying native models.
