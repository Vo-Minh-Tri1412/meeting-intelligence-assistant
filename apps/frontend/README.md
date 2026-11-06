# Meeting Intelligence frontend

React 18 / JavaScript (JSX), Vite 5, Tailwind CSS and DaisyUI. Shared transcript types
are generated TypeScript (`src/shared/contracts.generated.ts`); the application itself has not migrated fully to TypeScript.

```powershell
npm --prefix apps/frontend ci
npm --prefix apps/frontend run dev
```

In local development Vite runs on `http://localhost:3000` talking to Express/Socket.IO on port `8000` (in production / HTTPS tunnel mode, Express `:8000` serves `apps/frontend/dist` directly).
MongoDB is required for web accounts, meetings, media, tasks, and schedule events; Redis is optional for development.
The [backend](../backend/README.md) reads the repository-root `.env`.

All active routes operate in **100% English** and connect to real backend endpoints: `/login`, `/signup`, `/workspace` (`tasks`, `schedule`, `uploads`, `meetings`, `lab`), `/meet/:meetingId`, and `/media/:mediaId`.
- **Online Meeting (`/meet/:meetingId`)**: up to **6 simultaneous WebRTC Mesh participants** with chat and mic/camera controls. `useMeetingCapture` silently records isolated per-participant audio streams whenever a mic is active and automatically uploads them when the meeting ends for per-speaker ASR + Gemini `deep` synthesis (`onAudioChunk` 1000ms hooks remain reserved for post-MVP live ML routing).
- **Media Upload (`/workspace` → `/media/:mediaId`)**: streams video/audio files up to 2 GiB (with optional `expectedSpeakers` hint) to FFmpeg + ASR + Gemini, displaying synced transcript playback and editable `ProposalBatch` v0.1 cards for human approval into MongoDB `tasks` and `events`.
- Legacy mock preview screens, 1-on-1 call prototypes, and standalone test HTML pages have been removed.

```powershell
npm --prefix apps/frontend run contracts:check
npm --prefix apps/frontend run build
```

See [current tech stack](../../docs/architecture/TECH_STACK.md) and
[implementation status](../../docs/architecture/IMPLEMENTATION_STATUS.md).

## Connected upload & proposal approval flow

Workspace upload, uploaded-media history, `/media/:id`, and `/workspace` (`Tasks & deadlines`, `Schedule`, `Transcript lab`) all use the authenticated Node backend and MongoDB persistence. Upload byte progress and worker stages are real. The player restores uploaded files/results after reload, synchronizes transcript seeking, displays Gemini reasoning + `ProposalBatch` v0.1 cards, and persists approved tasks/events. AI-only retry reuses saved ASR. `VITE_API_BASE_URL` can override the default backend origin for local split-port development.
