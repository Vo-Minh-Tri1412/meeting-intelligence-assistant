# Workspace and meeting backend

Node/Express (`:8000`) serves the built React SPA (`apps/frontend/dist`), account sessions, MongoDB workspace records (`users`, `meetings`, `media`, `tasks`, `events`, `transcript_runs`), up to 6-participant room authorization (`MAX_MEETING_PARTICIPANTS = 6`), LiveKit SFU access tokens, media/transcript Python worker orchestration, and human-approved proposal mutations (`/actions/*`). Meeting audio/video flows through LiveKit rather than participant-to-participant mesh connections. Socket.IO continues to handle authorized room membership, chat, and application events. During online calls, browser-captured per-participant audio tracks are recorded and uploaded automatically when the meeting ends for per-speaker ASR and Gemini `deep` synthesis.

The service reads repository-root `.env` regardless of the npm launch directory. Configure
`MONGODB_URI`, `MONGODB_DATABASE`, `FRONTEND_ORIGIN`, a local `SESSION_SECRET`, and a reachable
LiveKit server using `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Keep the LiveKit
API credentials on the backend; the frontend receives only short-lived, room-scoped tokens.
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
Socket room entry checks MongoDB membership and issues a short-lived token scoped to that meeting.
The browser joins the LiveKit room for media; Socket.IO chat and meeting events remain scoped to
the authorized application room. Account expiry clears frontend auth state before returning to
login; reconnect restores application signaling and LiveKit handles media reconnection.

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
