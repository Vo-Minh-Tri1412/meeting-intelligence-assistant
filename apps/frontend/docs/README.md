# Web UI implementation notes

Team 3 owns the unified 100% English React/JSX workspace, up to 6-participant WebRTC Mesh `MeetingRoom`, and `MediaPlayerPage` in `apps/frontend`, plus the single-port Express/MongoDB/Socket.IO service in `apps/backend`.

`Workspace` connects directly to MongoDB-backed meetings, uploaded media, tasks, calendar events, and Transcript Lab runs. `MeetingRoom` at `/meet/:id` uses real 6-peer WebRTC Mesh signaling, captures isolated per-participant audio in the background (`useMeetingCapture`), and triggers post-meeting ASR + Gemini synthesis on hang-up (`onAudioChunk` hooks remain reserved for future live mid-meeting ML routing). Legacy mock preview screens have been removed.

Keep UI and shared contract generation synchronized using `contracts:check`. Document an
actual feature/API connection separately from a visual component or a screenshot fixture.
Current stack/status and runtime ports are authoritative in the shared
[tech inventory](../../../docs/architecture/TECH_STACK.md) and
[implementation matrix](../../../docs/architecture/IMPLEMENTATION_STATUS.md).
