# Meeting Intelligence frontend

React 18 / JavaScript (JSX), Vite 5, Tailwind CSS and DaisyUI. Shared transcript types
are generated TypeScript (`src/shared/contracts.generated.ts`); the application itself has not migrated fully to TypeScript.

```powershell
npm --prefix apps/frontend ci
npm --prefix apps/frontend run dev
```

In local development Vite runs on `http://localhost:3000` talking to Express/Socket.IO on port `8000` (in production / HTTPS tunnel mode, Express `:8000` serves `apps/frontend/dist` directly).
MongoDB is required for web accounts, meetings, tasks, and schedule events; Redis is optional for development.
The [backend](../backend/README.md) reads the repository-root `.env`.

All active routes operate in **100% English** and connect to real backend endpoints: `/login`, `/signup`, `/workspace` (`tasks`, `schedule`, `meetings`, `lab`) and `/meet/:meetingId`.
- **Online Meeting (`/meet/:meetingId`)**: up to **6 simultaneous WebRTC Mesh participants** with chat and mic/camera controls.
- Legacy mock preview screens, 1-on-1 call prototypes, and standalone test HTML pages have been removed.

```powershell
npm --prefix apps/frontend run contracts:check
npm --prefix apps/frontend run build
```

See [current tech stack](../../docs/architecture/TECH_STACK.md) and
[implementation status](../../docs/architecture/IMPLEMENTATION_STATUS.md).

## Proposal approval flow

`/workspace` (`Tasks & deadlines`, `Schedule`, `Transcript lab`, `Meetings`) uses the authenticated Node backend and MongoDB persistence; approved tasks/events are persisted. `VITE_API_BASE_URL` can override the default backend origin for local split-port development.
