# Workspace and meeting backend

Node/Express owns account sessions, MongoDB meeting records, two-party room authorization
and Socket.IO chat/WebRTC signaling. Browser media is peer-to-peer; it is not forwarded to ASR.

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

Default port: 8000. Start the Python audio API separately on 8001.
`POST /meeting/join` verifies the password before claiming an empty participant slot.
Socket room entry checks MongoDB membership; signaling/chat are scoped to the joined room.
The current peer design admits two connected sockets. Account expiry clears frontend auth
state before returning to login; disconnect/reconnect recreates room signaling.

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
