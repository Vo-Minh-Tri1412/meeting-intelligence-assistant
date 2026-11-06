# Web UI implementation notes

Team 3 owns the React/JSX workspace and two-party WebRTC prototype in `apps/frontend`,
plus the Express/MongoDB/Socket.IO service in `apps/backend`.

`Workspace` uses server meeting/call-history data. `MeetingRoom` at `/meet/:id` uses real
WebRTC signaling. The separate `/calendar`, `/history`, `/meeting/:id` and `/media/:id`
pages are visual previews. Their AI panels, records and processing progress use mocks;
approval edits remain local. A visible notice links back to `/workspace`.
They do not indicate that live ASR, proposal execution or calendar persistence is implemented.

Keep UI and shared contract generation synchronized using `contracts:check`. Document an
actual feature/API connection separately from a visual component or a screenshot fixture.
Current stack/status and runtime ports are authoritative in the shared
[tech inventory](../../../docs/architecture/TECH_STACK.md) and
[implementation matrix](../../../docs/architecture/IMPLEMENTATION_STATUS.md).
