"""Explicit internal attachment to the existing room delivery boundary; no model loading."""

from meeting_audio.application._coordinator_binding import CoordinatorBinding
from meeting_audio.application._observation_reliability import (
    CompletedSegmentBridge,
    ResultTranscriptRouter,
)
from meeting_audio.application.reconciliation_fsm import ReconciliationFSM


def attach_completed_audio(app, rooms, room_id, coordinator, diarizer, *, history_limit=256,
                           queue_limit=32, byte_limit=32*1024*1024,
                           producer_lifecycle=False, retained_closed=32,
                           experimental_speakers=False):
    if not app.state.completed_audio_enabled:
        raise RuntimeError("completed audio integration is disabled")
    if room_id in app.state.completed_audio_sessions:
        raise ValueError("room already owns a session; reuse its binding or use a new room identity")
    if not hasattr(app.state, "retired_completed_rooms"):
        app.state.retired_completed_rooms = set()
    if room_id in app.state.retired_completed_rooms or coordinator.is_closed:
        raise ValueError("retired room or closed producer requires a fresh session identity")
    if not room_id or coordinator.session_id != room_id:
        raise ValueError("explicit coordinator session_id must equal room identity")

    delivery_head = None
    acknowledged = set()

    async def deliver(segment):
        nonlocal delivery_head
        # The existing signaling boundary already transports typed JSON dicts.
        # This opt-in event carries the unchanged public TranscriptSegment schema.
        # Only trusted ASGI middleware can populate connection state. Signaling membership alone grants no transcript rights.
        recipients=[client for client in rooms.rooms.get(room_id, ())
                    if room_id in getattr(getattr(client,'state',None),'transcript_meetings', ())]
        if not recipients:
            raise RuntimeError("no room recipients; transcript retained for retry")
        if delivery_head is not segment:
            delivery_head = segment
            acknowledged.clear()
        message = {"type": "transcript", "segment": segment.model_dump(mode="json")}
        for client in recipients:
            if client not in acknowledged:
                await rooms._send_to(client, message)
                acknowledged.add(client)
        delivery_head = None
        acknowledged.clear()

    router = ResultTranscriptRouter(ReconciliationFSM(room_id), history_limit=history_limit,
                                    experimental_speakers=experimental_speakers)
    binding = CoordinatorBinding(coordinator, CompletedSegmentBridge(router, diarizer), deliver,
                                 queue_limit=queue_limit, byte_limit=byte_limit,
                                 producer_lifecycle=producer_lifecycle, retained_closed=retained_closed)
    app.state.completed_audio_sessions[room_id] = binding
    return binding


async def release_completed_audio(app, room_id, *, tombstone_limit=1024):
    """Explicit close/ACK before releasing heavy session ownership; no room ID reuse."""
    retired = getattr(app.state, "retired_completed_rooms", set())
    if room_id in retired:
        return
    if len(retired) >= tombstone_limit:
        raise RuntimeError("retired room identity budget exhausted; no identity forgotten")
    binding = app.state.completed_audio_sessions[room_id]
    await binding.close()
    if binding.pending_audio_bytes or binding.bridge.router.pending_output:
        raise RuntimeError("cannot release pending recovery or delivery data")
    retired.add(room_id)
    app.state.retired_completed_rooms = retired
    del app.state.completed_audio_sessions[room_id]
    binding.coordinator._mia_completed_binding = None
