# Meeting Intelligence frontend

React 18 / JavaScript (JSX), Vite 5, Tailwind CSS and DaisyUI. Shared transcript types
are generated TypeScript; the application itself has not migrated fully to TypeScript.

```powershell
npm --prefix apps/frontend ci
npm --prefix apps/frontend run dev
```

The default UI is `http://localhost:3000`, with Express/Socket.IO on port 8000.
MongoDB is required for web accounts and meeting records; Redis is optional for development.
The [backend](../backend/README.md) reads the repository-root `.env`.

Backend-connected routes are `/login`, `/signup`, `/workspace` and `/meet/:meetingId`.
The room is a two-party WebRTC prototype with chat and mic/camera controls. Server-side
membership checks protect room entry/signaling. An expired HTTP session clears local auth;
reconnected sockets rejoin after local media preparation.

The default `/` opens `/calendar`. `/calendar`, `/history`, `/meeting/:meetingId` and
`/media/:mediaId` are visual test pages with an explicit preview notice. Calendar/history,
AI transcripts/proposals, upload/analysis progress and approvals use mock data or local state.
AI panels are mounted in `/meeting` and `/media`; these are distinct from the real `/meet`
signaling route. Uploads in this preview do not invoke ASR/Gemini or persist server records.
Browser-call audio does not yet feed Python ASR/Gemini.
The separate `/audio-demo` screen on port 8001 is an integration test UI.

```powershell
npm --prefix apps/frontend run contracts:check
npm --prefix apps/frontend run build
```

See [current tech stack](../../docs/architecture/TECH_STACK.md) and
[implementation status](../../docs/architecture/IMPLEMENTATION_STATUS.md).

## Connected upload flow

Workspace upload, uploaded-media history and /media/:id now use the authenticated Node
backend. Upload byte progress and worker stages are real. The player restores uploaded
files/results after reload, synchronizes transcript seeking and displays Gemini text/errors.
AI-only retry reuses saved ASR. Calendar and online meeting previews remain separate.
VITE_API_BASE_URL can override the default backend origin for local verification.
