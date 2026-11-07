"""Internal authentication/queue/lifecycle tests use an explicit lightweight session."""

import asyncio
import time
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from meeting_api.main import create_app
from meeting_api.settings import Settings
from meeting_api.transport.live_audio import validate_start


def handshake(**changes):
    return {"type": "START", "version": 1, "secret": "s"*32, "stream_id": str(uuid4()),
            "meeting_id": "m", "offset_sample": 0, "sequence_offset": 0,
            "sample_rate": 16000, "format": "f32le-mono", **changes}


class Session:
    def __init__(self, start, sink):
        self.stream_id = start["stream_id"]
        self.cursor = self.offset = 0
        self.closed = False

    async def initialize(self):
        pass

    async def feed(self, data):
        from meeting_api.live_audio_session import decode_frame
        seq, first, audio = decode_frame(data)
        assert first == self.cursor
        self.cursor += len(audio)
        return dict(type="AUDIO_ACK", sequence=seq, received_samples=self.cursor,
                    stream_id=self.stream_id)

    async def close(self):
        self.closed = True

    def stopped(self):
        return dict(type="STOPPED", stream_id=self.stream_id, received_samples=self.cursor)


def app():
    application = create_app(Settings(_env_file=None, live_audio_enabled=True, live_audio_secret="s"*32))
    application.state.live_audio_factory = Session
    return application


@pytest.mark.parametrize("changes", [{"version": 2}, {"version": True}, {"sample_rate": 48000},
                                     {"offset_sample": True}, {"format": "int16"},
                                     {"stream_id": "invalid"}, {"meeting_id": ""}])
def test_protocol_rejects_invalid(changes):
    with pytest.raises(ValueError):
        validate_start(handshake(**changes))


def test_authentication_precedes_allocation():
    a = app()
    with TestClient(a) as client, client.websocket_connect("/api/internal/live-audio") as ws:
        ws.send_json(handshake(secret="wrong"))
        assert ws.receive_json()["type"] == "FAILED"
        assert not a.state.live_audio_sessions


def test_pcm_ack_and_stop_lifecycle():
    from meeting_api.live_audio_session import HEADER
    a = app()
    with TestClient(a) as client, client.websocket_connect("/api/internal/live-audio") as ws:
        start = handshake()
        ws.send_json(start)
        assert ws.receive_json()["type"] == "START_READY"
        ws.send_json(dict(type="BEGIN", stream_id=start["stream_id"], offset_sample=100))
        assert ws.receive_json()["type"] == "BEGIN_ACK"
        ws.send_bytes(HEADER.pack(0, 0, 1)+b"\0"*4)
        assert ws.receive_json()["received_samples"] == 1
        ws.send_json(dict(type="STOP", stream_id=start["stream_id"]))
        assert ws.receive_json()["type"] == "STOPPED"


def test_startup_failure_cleans_slot():
    class Failed(Session):
        async def initialize(self):
            raise RuntimeError("controlled unavailable model")
    a = app()
    a.state.live_audio_factory = Failed
    with TestClient(a) as client, client.websocket_connect("/api/internal/live-audio") as ws:
        ws.send_json(handshake())
        assert ws.receive_json()["type"] == "FAILED"
    assert not a.state.live_audio_sessions


def test_concurrent_start_does_not_allocate_second_session():
    a = app()
    with TestClient(a) as client:
        with client.websocket_connect("/api/internal/live-audio") as first:
            first.send_json(handshake())
            assert first.receive_json()["type"] == "START_READY"
            with client.websocket_connect("/api/internal/live-audio") as second:
                second.send_json(handshake())
                assert "capacity" in second.receive_json()["message"]


def test_secret_and_timeout_configuration():
    with pytest.raises(ValueError):
        Settings(_env_file=None, live_audio_enabled=True)
    with pytest.raises(ValueError):
        Settings(_env_file=None, live_audio_timeout_s=0)


def test_slow_start_retains_capacity_until_worker_really_finishes():
    class Slow(Session):
        async def initialize(self):
            await asyncio.sleep(.4)
    a = create_app(Settings(_env_file=None, live_audio_enabled=True,
                            live_audio_secret="s"*32, live_audio_timeout_s=.1))
    a.state.live_audio_factory = Slow
    with TestClient(a) as client:
        with client.websocket_connect("/api/internal/live-audio") as ws:
            ws.send_json(handshake())
            assert ws.receive_json()["type"] == "FAILED"
        assert len(a.state.live_audio_sessions) == 1
        time.sleep(.45)
        assert not a.state.live_audio_sessions


def test_ingress_overflow_fails_instead_of_silently_dropping():
    from meeting_api.live_audio_session import HEADER
    class Slow(Session):
        async def feed(self, data):
            await asyncio.sleep(.25)
            return await super().feed(data)
    a = app()
    a.state.live_audio_factory = Slow
    with TestClient(a) as client, client.websocket_connect("/api/internal/live-audio") as ws:
        start = handshake()
        ws.send_json(start)
        assert ws.receive_json()["type"] == "START_READY"
        ws.send_json(dict(type="BEGIN", stream_id=start["stream_id"], offset_sample=0))
        assert ws.receive_json()["type"] == "BEGIN_ACK"
        for i in range(8):
            ws.send_bytes(HEADER.pack(i, i, 1)+b"\0"*4)
        responses = []
        while not responses or responses[-1]["type"] != "FAILED":
            responses.append(ws.receive_json())
        assert responses[-1]["type"] == "FAILED"
        assert "overflow" in responses[-1]["message"]


class CleanupSession(Session):
    instances = []
    gate = None
    error = None

    def __init__(self, start, sink):
        super().__init__(start, sink)
        self.finalizations = 0
        self.entered = asyncio.Event()
        type(self).instances.append(self)

    async def initialize(self):
        self.entered.set()
        if self.gate is not None:
            await self.gate.wait()
        if self.error is not None:
            raise RuntimeError(self.error)

    async def close(self):
        if not self.closed:
            self.finalizations += 1
            self.closed = True


async def cleanup_harness(factory, *, close_after_failure=False):
    from types import SimpleNamespace

    from starlette.websockets import WebSocket, WebSocketState

    from meeting_api.transport.live_audio import live_audio_router

    incoming, outgoing = asyncio.Queue(), asyncio.Queue()
    state = SimpleNamespace(live_audio_sessions={}, live_audio_cleanup=set(), live_audio_factory=factory)

    async def send(packet):
        await outgoing.put(packet)
        if close_after_failure and packet["type"] == "websocket.send":
            import json
            if json.loads(packet["text"]).get("type") == "FAILED":
                websocket.application_state = WebSocketState.DISCONNECTED

    class CountedWebSocket(WebSocket):
        close_attempts = 0

        async def close(self, *args, **kwargs):
            self.close_attempts += 1
            return await super().close(*args, **kwargs)

    websocket = CountedWebSocket({"type": "websocket", "app": SimpleNamespace(state=state)}, incoming.get, send)
    await incoming.put({"type": "websocket.connect"})
    import json
    start = handshake()
    await incoming.put({"type": "websocket.receive", "text": json.dumps(start)})
    settings = Settings(_env_file=None, live_audio_enabled=True, live_audio_secret="s"*32, live_audio_timeout_s=.1)
    endpoint = live_audio_router(settings).routes[0].endpoint
    task = asyncio.create_task(endpoint(websocket))
    return SimpleNamespace(ws=websocket, task=task, state=state, incoming=incoming, outgoing=outgoing, start=start)


async def next_control(harness, expected):
    import json
    while True:
        packet = await asyncio.wait_for(harness.outgoing.get(), 2)
        if packet["type"] == "websocket.send":
            event = json.loads(packet["text"])
            if event["type"] == expected:
                return event


async def finish_cleanup(harness):
    if harness.state.live_audio_cleanup:
        await asyncio.wait_for(asyncio.gather(*harness.state.live_audio_cleanup), 2)


@pytest.mark.asyncio
async def test_already_closed_startup_failure_does_not_attempt_second_close():
    class Failed(CleanupSession):
        error = "controlled missing asset"
    h = await cleanup_harness(Failed, close_after_failure=True)
    event = await next_control(h, "FAILED")
    assert event["message"] == "controlled missing asset"
    await h.task
    await finish_cleanup(h)
    assert h.ws.close_attempts == 0
    assert not h.state.live_audio_sessions


@pytest.mark.asyncio
async def test_client_disconnect_does_not_send_another_close():
    h = await cleanup_harness(CleanupSession)
    await next_control(h, "START_READY")
    await h.incoming.put({"type": "websocket.disconnect", "code": 1000})
    await h.task
    await finish_cleanup(h)
    assert h.ws.close_attempts == 0
    assert CleanupSession.instances[-1].finalizations == 1


@pytest.mark.asyncio
async def test_cancellation_during_startup_retains_slot_and_does_not_cancel_owner():
    class Slow(CleanupSession):
        gate = asyncio.Event()
    h = await cleanup_harness(Slow)
    while not h.state.live_audio_sessions:
        await asyncio.sleep(0)
    session = next(iter(h.state.live_audio_sessions.values()))
    await session.entered.wait()
    h.task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await h.task
    assert h.state.live_audio_sessions and not session.closed
    Slow.gate.set()
    await finish_cleanup(h)
    assert session.finalizations == 1 and not h.state.live_audio_sessions


@pytest.mark.asyncio
async def test_normal_stop_finalizes_once_then_disconnect_is_safe():
    import json
    h = await cleanup_harness(CleanupSession)
    await next_control(h, "START_READY")
    await h.incoming.put({"type": "websocket.receive", "text": json.dumps({"type": "STOP", "stream_id": h.start["stream_id"]})})
    await next_control(h, "STOPPED")
    await h.task
    await finish_cleanup(h)
    await h.incoming.put({"type": "websocket.disconnect", "code": 1000})
    await h.ws.receive()
    from meeting_api.transport.live_audio import close_transport
    await close_transport(h.ws)
    assert h.ws.close_attempts == 1
    assert CleanupSession.instances[-1].finalizations == 1


@pytest.mark.asyncio
async def test_close_does_not_swallow_unexpected_lifecycle_failure():
    from starlette.websockets import WebSocketState

    from meeting_api.transport.live_audio import close_transport

    class Broken:
        application_state = client_state = WebSocketState.CONNECTED

        async def close(self):
            raise RuntimeError("unexpected close implementation failure")

    with pytest.raises(RuntimeError, match="unexpected close implementation"):
        await close_transport(Broken())
