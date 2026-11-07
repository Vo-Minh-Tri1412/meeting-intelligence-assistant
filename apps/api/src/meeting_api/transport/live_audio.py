"""Internal authenticated WebSocket, with bounded ingress and one pipeline owner."""

import asyncio
import hmac
import json
import logging
from uuid import UUID

from fastapi import APIRouter, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState

from meeting_api.live_audio_session import LiveAudioSession

log = logging.getLogger(__name__)


async def close_transport(ws):
    """One close owner; a completed/client close needs no second ASGI send."""
    if (ws.application_state is WebSocketState.DISCONNECTED
            or ws.client_state is WebSocketState.DISCONNECTED):
        return
    try:
        await ws.close()
    except (WebSocketDisconnect, OSError):
        # A remote disconnect can race the state check. Unexpected RuntimeError
        # remains observable rather than swallowing an unrelated lifecycle fault.
        log.debug("live_audio remote disconnected during close")


def validate_start(message):
    if (message.get("type") != "START" or type(message.get("version")) is not int
            or message["version"] != 1):
        raise ValueError("invalid protocol version")
    UUID(message["stream_id"])
    if not isinstance(message.get("meeting_id"), str) or not 1 <= len(message["meeting_id"]) <= 200:
        raise ValueError("invalid meeting")
    if message.get("sample_rate") != 16000 or message.get("format") != "f32le-mono":
        raise ValueError("invalid PCM format")
    for key in ("offset_sample", "sequence_offset"):
        if type(message.get(key)) is not int or not 0 <= message[key] <= 2**53 - 1:
            raise ValueError("invalid timeline")


def live_audio_router(settings):
    router = APIRouter()

    @router.websocket("/api/internal/live-audio")
    async def live_audio(ws: WebSocket):
        if not settings.live_audio_enabled:
            await ws.close(code=1008)
            return
        await ws.accept()
        timeout = settings.live_audio_timeout_s
        state = ws.app.state
        send_lock = asyncio.Lock()
        session = None
        reader = worker = init = None
        pending_relay = {}
        queue = asyncio.Queue(maxsize=4)
        stopped = False
        begun = False

        def observe(event):
            # Optional acceptance instrumentation; no audio/text or contract change.
            observer = getattr(state, "live_audio_observer", None)
            if observer is not None:
                observer(dict(event=event, stream_id=getattr(session, "stream_id", None),
                              ingress_queued=queue.qsize()))

        async def send(message):
            async with send_lock:
                await asyncio.wait_for(ws.send_json(message), timeout)

        async def sink(segment):
            event_id = f"{segment.segment_id}:{segment.revision}"
            future = asyncio.get_running_loop().create_future()
            pending_relay[event_id] = future
            try:
                await send(dict(type="transcript_segment", stream_id=session.stream_id,
                                event_id=event_id, segment=segment.model_dump(mode="json")))
                await asyncio.wait_for(future, timeout)
            finally:
                pending_relay.pop(event_id, None)

        async def read():
            nonlocal stopped, begun
            while True:
                packet = await ws.receive()
                if packet["type"] == "websocket.disconnect":
                    raise ConnectionError("internal relay disconnected")
                data = packet.get("bytes")
                if data is not None:
                    if stopped or not begun or len(data) > 6416:
                        raise ValueError("audio after stop or frame too large")
                    queue.put_nowait(data)
                    observe("ingress_enqueued")
                else:
                    raw = packet.get("text", "")
                    if len(raw) > 2048:
                        raise ValueError("control too large")
                    msg = json.loads(raw)
                    if msg.get("stream_id") != session.stream_id:
                        raise ValueError("stream mismatch")
                    if msg.get("type") == "TRANSCRIPT_RELAY_ACK":
                        future = pending_relay.get(msg.get("event_id"))
                        if future is None or future.done():
                            raise ValueError("unexpected relay ACK")
                        future.set_result(True)
                    elif msg.get("type") == "BEGIN" and not stopped and not begun:
                        offset = msg.get("offset_sample")
                        if type(offset) is not int or not session.offset <= offset <= 2**53 - 1:
                            raise ValueError("invalid capture origin")
                        session.offset = offset
                        begun = True
                        await send(dict(type="BEGIN_ACK", stream_id=session.stream_id))
                    elif msg.get("type") == "STOP" and not stopped:
                        stopped = True
                        queue.put_nowait(None)
                    else:
                        raise ValueError("invalid stream control")

        async def consume():
            while True:
                data = await queue.get()
                observe("ingress_dequeued")
                if data is None:
                    await session.close()
                    state.live_audio_sessions.pop(session.stream_id, None)
                    await send(session.stopped())
                    return
                await send(await session.feed(data))

        try:
            raw = await asyncio.wait_for(ws.receive_text(), timeout)
            if len(raw) > 4096:
                raise ValueError("handshake too large")
            start = json.loads(raw)
            secret = settings.live_audio_secret.get_secret_value() if settings.live_audio_secret else ""
            supplied = start.pop("secret", None)
            if not secret or not isinstance(supplied, str) or not hmac.compare_digest(secret, supplied):
                raise ValueError("internal authentication failed")
            validate_start(start)
            # Reserve before asynchronous expensive initialization, including stalled startup.
            if state.live_audio_sessions:
                raise ValueError("ASR capacity occupied")
            factory = getattr(state, "live_audio_factory", LiveAudioSession)
            session = factory(start, sink)
            state.live_audio_sessions[session.stream_id] = session
            init = asyncio.create_task(session.initialize())
            await asyncio.wait_for(asyncio.shield(init), timeout)
            await send(dict(type="START_READY", stream_id=session.stream_id, sample_rate=16000))
            reader = asyncio.create_task(read())
            worker = asyncio.create_task(consume())
            done, _ = await asyncio.wait((reader, worker), return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except Exception as exc:
            log.warning("live_audio failure stream=%s kind=%s", getattr(session, "stream_id", None), type(exc).__name__)
            message = str(exc)[:180]
            if isinstance(exc, asyncio.QueueFull):
                message = "Python ingress queue overflow; unsafe new audio stopped"
            elif isinstance(exc, TimeoutError):
                message = "Internal ASR deadline exceeded; worker state may be uncertain"
            try:
                await send(dict(type="FAILED", message=message,
                                stream_id=getattr(session, "stream_id", None)))
            except Exception:
                pass
        finally:
            if reader:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
            for future in pending_relay.values():
                if not future.done():
                    future.set_exception(ConnectionError("relay closed"))

            async def cleanup():
                # Never cancel a model worker or close its backend concurrently.
                if init:
                    await asyncio.gather(init, return_exceptions=True)
                if worker and not worker.done():
                    # Stop any queued audio after failure; finish only the owned in-flight call.
                    while not queue.empty():
                        queue.get_nowait()
                    queue.put_nowait(None)
                if worker:
                    await asyncio.gather(worker, return_exceptions=True)
                if session:
                    try:
                        await session.close()
                    except Exception:
                        log.exception("retained failed live session %s", session.stream_id)
                        return  # Retain slot for operator inspection, no unsafe restart.
                    state.live_audio_sessions.pop(session.stream_id, None)

            task = asyncio.create_task(cleanup())
            state.live_audio_cleanup.add(task)
            task.add_done_callback(state.live_audio_cleanup.discard)
            await close_transport(ws)

    return router
