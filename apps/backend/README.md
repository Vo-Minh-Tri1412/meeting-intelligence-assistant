# Workspace and meeting backend

Node/Express (`:8000`) serves the built React SPA (`apps/frontend/dist`), account sessions, MongoDB workspace records (`users`, `meetings`, `media`, `tasks`, `events`, `transcript_runs`), up to 6-participant room authorization (`MAX_MEETING_PARTICIPANTS = 6`), Socket.IO mesh WebRTC signaling, media/transcript Python worker orchestration, and human-approved proposal mutations (`/actions/*`). During online calls, per-participant audio tracks are captured in the browser (`useMeetingCapture`) and uploaded automatically when the meeting ends for per-speaker ASR and Gemini `deep` synthesis.

The service reads repository-root `.env` regardless of the npm launch directory. Configure
`MONGODB_URI`, `MONGODB_DATABASE`, `FRONTEND_ORIGIN` and a local `SESSION_SECRET`.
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
Socket room entry checks MongoDB membership; targeted `{ to, from }` mesh signaling and chat are scoped to the joined room, admitting up to six connected sockets. Account expiry clears frontend auth
state before returning to login; disconnect/reconnect recreates room signaling.

Node tests use fixture repositories/sockets to exercise authorization, slot-claim failure and
missing Redis. They do not require a real MongoDB server or physical audio/video devices.

## MultiTrack meeting summaries and spoken project advice

New rooms use MultiTrack. A granted microphone can send live WebRTC audio if the
recording fails. The room shows a warning and the transcript may have a gap.
The technical capture screen is available at `/meet/:id?qa=1`.

Set `DAILY_API_KEY` in the root `.env` and restart the backend to use Daily SFU
for new MultiTrack meetings. Each app meeting keeps its chosen transport so
opening the same link always selects the same room. The backend creates a
private Daily room and gives admitted users a short-lived meeting token. Audio
and video travel through Daily. The app continues to handle mic grants, local
recording and transcription. Existing rooms retain their original transport.
For Daily rooms, `?qa=1` opens diagnostics in the regular call screen.

For calls across networks, set `MULTITRACK_TURN_URL` and
`MULTITRACK_TURN_SHARED_SECRET` on the server for short-lived TURN credentials.
Both meeting modes can also use the complete Legacy `TURN_URL`, `TURN_USERNAME`
and `TURN_CREDENTIAL` configuration. Use `MULTITRACK_FORCE_RELAY=true` to
verify relay connectivity, then unset it to allow direct connections.

Set `MULTITRACK_MEETING_BYTES` and `MULTITRACK_TOTAL_BYTES` for the expected
recording load. Each 48 kHz mono Float32 microphone uses about 691 MB per hour,
plus space for indexes and exports. The host's Diagnostics panel shows the
remaining recording time at the current input rate.

Use HTTPS and a unique `SESSION_SECRET` in production. Fixture mode binds to
loopback and is disabled in production. The public tunnel launcher rejects a
backend that exposes fixture accounts.

Set `LIVE_MEETING_INSIGHTS_ENABLED=true` in the root `.env` and restart the backend. Use a
MultiTrack room with live ASR configured and set `FAST_LLM_API_KEY` or `GEMINI_API_KEY`.
The call toolbar opens the meeting summary. To request advice, turn on the mic, say
“Trợ lý ơi” followed by the full project question, then pause briefly. The AI panel shows
the recognized request and the answer to the admitted participants.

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
