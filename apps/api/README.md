# API

This area follows the [architecture](../../docs/architecture/SYSTEM.md) and [development workflow](../../docs/development/WORKFLOW.md).

The API exposes `/api/health` and a lightweight WebSocket signaling endpoint at
`/api/ws/{room_id}`. It does not relay media: it forwards WebRTC offers, answers,
ICE candidates, and chat messages between participants in a room.

Start it from the repository root with:

```powershell
uv run uvicorn meeting_api.main:app --app-dir apps/api/src --host 127.0.0.1 --port 8000
```

Rooms are held in memory and are intended for local development. A production
deployment should use a durable signaling/session layer and configure TURN
servers for reliable connectivity across networks.
