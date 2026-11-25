# Workspace and meeting backend

Node/Express (`:8000`) serves the built React SPA (`apps/frontend/dist`), account sessions, MongoDB workspace records (`users`, `meetings`, `media`, `tasks`, `events`, `transcript_runs`), up to 6-participant room authorization (`MAX_MEETING_PARTICIPANTS = 6`), a self-hosted mediasoup SFU, media/transcript Python worker orchestration, and human-approved proposal mutations (`/actions/*`). Meeting audio and video flow through mediasoup routers and WebRTC transports hosted by this Node backend, not participant-to-participant mesh connections or an external media service. Socket.IO handles authorized room membership, mediasoup signaling, chat, and application events. During online calls, browser-captured per-participant audio tracks are recorded and uploaded automatically when the meeting ends for per-speaker ASR and Gemini `deep` synthesis.

The service reads repository-root `.env` regardless of the npm launch directory. Configure
`MONGODB_URI`, `MONGODB_DATABASE`, `FRONTEND_ORIGIN`, and a local `SESSION_SECRET`. The mediasoup
worker runs inside the backend process. For local development, the default `MEDIASOUP_LISTEN_IP`
is `127.0.0.1`. For a public deployment, set `MEDIASOUP_LISTEN_IP=0.0.0.0`,
`MEDIASOUP_ANNOUNCED_ADDRESS` to the server's reachable public IP or DNS name, and open the
`MEDIASOUP_RTC_MIN_PORT`-`MEDIASOUP_RTC_MAX_PORT` range for UDP and TCP in host/cloud firewalls.
Keep Node.js at version 22 or newer and install the native mediasoup worker requirements.
The HTTPS web tunnel exposes only HTTP/WebSocket traffic; it does not expose these media ports.
Use a server with publicly routed UDP/TCP ports for remote callers (or add a separately configured
TURN relay for restrictive client networks).
Redis at `REDIS_URL` is optional in development; without it, in-memory sessions reset on restart.

```powershell
npm --prefix apps/backend ci
npm --prefix apps/backend start
npm --prefix apps/backend test
npm --prefix apps/backend run list-users
npm --prefix apps/backend run reset-password
```

Useful admin commands:
- List all known users: `npm --prefix apps/backend run list-users`
- Reset a user password: `npm --prefix apps/backend run reset-password`

## MongoDB-free fixture mode

Start the backend and frontend with in-memory test data:

```powershell
npm --prefix apps/backend run start:fixture
npm --prefix apps/frontend run dev
```

No MongoDB or Redis server is required in this mode. Data is reset whenever the backend starts.
To publish the built app through a temporary Cloudflare HTTPS tunnel without starting MongoDB, run
`.\scripts\start_public_host.ps1 -FixtureMode -SkipBuild -Detach`. The tunnel exposes the web app,
but does not proxy mediasoup's UDP/TCP ports; remote meeting media needs separate public media
networking.

Test accounts:

| Name | Email | Password |
| --- | --- | --- |
| AAA | `aaa@test.local` | `aaa` |
| BBB | `bbb@test.local` | `bbb` |
| CCC | `ccc@test.local` | `ccc` |

Fixture meeting ID: `11111111-1111-4111-8111-111111111111`

Fixture meeting password: `123456`

Default port: 8000 (serves SPA + REST + Socket.IO on one port; pair with `scripts/start_public_host.ps1` for a public HTTPS Cloudflare tunnel).
`POST /meeting/join` verifies the password before claiming a participant slot (up to 6 participants).
Socket room entry checks MongoDB membership before joining the meeting-scoped mediasoup router.
Clients negotiate separate send/receive transports over Socket.IO and exchange WebRTC media with
the server-side SFU. Chat and meeting events remain scoped to the authorized application room.
Account expiry clears frontend auth state before returning to login; reconnect rejoins the room and
recreates the mediasoup transports.

Node tests use fixture repositories/sockets to exercise authorization, slot-claim failure and
missing Redis. They do not require a real MongoDB server or physical audio/video devices.

## Uploaded media

POST /media/uploads streams authenticated uploads to runtime/media (default 2 GiB budget).
GET /media lists only the session owner's uploads; GET /media/:id and /content enforce
ownership, with Range playback. POST /media/:id/retry restarts processing or performs
AI-only analysis using the saved transcript. One Python worker runs at a time (four pending
jobs maximum). Processing states/results are persisted on disk. Interrupted jobs can be retried.

Install FFmpeg/FFprobe on PATH, run `uv sync --locked --all-packages --extra asr --group data`,
and acquire the ASR artifacts before starting the backend. The worker uses the root .venv;
MEDIA_PYTHON_EXECUTABLE can override it. MIA_ASR_MODELS_DIR can select an existing model
cache. Gemini remains opt-in and uses root .env credentials. Raw media/results stay outside Git.

The media worker also detects user-local WinGet FFmpeg installs on Windows, including
when its launcher still has an older PATH. Set `MEETING_AUDIO_FFMPEG_EXECUTABLE` and
`MEETING_AUDIO_FFPROBE_EXECUTABLE` in root `.env` to use explicit executable paths.

MediaRecorder WebM files are remuxed to a separate `playback.webm` with duration and
seek indexes, preserving the uploaded source and codecs. The authenticated content
endpoint serves this indexed copy with byte-range support when it is available.
