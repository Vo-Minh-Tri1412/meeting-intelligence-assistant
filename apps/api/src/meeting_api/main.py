"""HTTP health and WebRTC signaling endpoints."""

import asyncio
from collections import defaultdict
from contextlib import asynccontextmanager
from functools import partial
from typing import DefaultDict

from fastapi import FastAPI, WebSocket
from starlette.websockets import WebSocketDisconnect

from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_api.settings import Settings
from meeting_api.transport.http.audio import audio_router


class RoomManager:
    def __init__(self) -> None:
        self.rooms: DefaultDict[str, list[WebSocket]] = defaultdict(list)

    async def connect(self, room_id: str, websocket: WebSocket) -> None:
        await websocket.accept()
        existing_clients = len(self.rooms[room_id])
        self.rooms[room_id].append(websocket)
        if existing_clients:
            await self.broadcast(room_id, websocket, {"type": "peer-joined"})

    def disconnect(self, room_id: str, websocket: WebSocket) -> None:
        room = self.rooms.get(room_id, [])
        if websocket in room:
            room.remove(websocket)
        if not room:
            self.rooms.pop(room_id, None)

    async def broadcast(self, room_id: str, sender: WebSocket, message: dict) -> None:
        for client in list(self.rooms.get(room_id, [])):
            if client is not sender:
                await self._send_to(client, message)

    async def _send_to(self, client: WebSocket, message: dict) -> None:
        await client.send_json(message)


def create_app(settings: Settings | None = None, *, audio_service: AudioAnalysisService | None = None) -> FastAPI:
    active_settings = settings if settings is not None else Settings()

    @asynccontextmanager
    async def lifespan(app):
        yield
        if app.state.live_audio_cleanup:
            await asyncio.gather(*app.state.live_audio_cleanup)
        failures = []
        for binding in app.state.completed_audio_sessions.values():
            try:
                await binding.close()
            except Exception as exc:
                failures.append(exc)
        if failures:
            raise ExceptionGroup("audio shutdown incomplete; pending work retained in app state", failures)

    app = FastAPI(title="Meeting Intelligence Assistant", version="0.1.0", lifespan=lifespan)
    rooms = RoomManager()
    app.state.completed_audio_enabled = active_settings.completed_audio_enabled
    app.state.completed_audio_sessions = {}
    app.state.rooms = rooms
    app.state.live_audio_sessions = {}
    app.state.live_audio_cleanup = set()
    from meeting_api.transport.live_audio import live_audio_router

    app.include_router(live_audio_router(active_settings))
    if active_settings.completed_audio_enabled:
        from meeting_api._audio_integration import attach_completed_audio

        app.state.attach_completed_audio = partial(attach_completed_audio, app, rooms)
    app.include_router(audio_router(audio_service or AudioAnalysisService()))

    @app.get("/api/health")
    def health() -> dict[str, str | bool]:
        return {
            "status": "foundation_ready",
            "environment": active_settings.app_env,
            "llm_profiles_configured": active_settings.profiles_configured,
            "inference_implemented": True,
        }

    @app.websocket("/api/ws/{room_id}")
    async def signaling(websocket: WebSocket, room_id: str) -> None:
        await rooms.connect(room_id, websocket)
        await websocket.send_json({"type": "room-size", "size": len(rooms.rooms[room_id])})
        try:
            while True:
                message = await websocket.receive_json()
                if not isinstance(message, dict) or not isinstance(message.get("type"), str):
                    await websocket.send_json({"type": "error", "message": "Invalid signaling message."})
                    continue
                await rooms.broadcast(room_id, websocket, message)
        except (WebSocketDisconnect, RuntimeError):
            rooms.disconnect(room_id, websocket)
            await rooms.broadcast(room_id, websocket, {"type": "peer-left"})

    return app


app = create_app()
