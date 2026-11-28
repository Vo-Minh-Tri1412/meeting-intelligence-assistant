# Workspace and meeting backend

Node/Express (`:8000`) serves the built React SPA (`apps/frontend/dist`), account sessions, MongoDB workspace records (`users`, `meetings`, `tasks`, `events`, `transcript_runs`), up to 6-participant room authorization (`MAX_MEETING_PARTICIPANTS = 6`), Socket.IO mesh WebRTC signaling, transcript Python worker orchestration, and human-approved proposal mutations (`/actions/*`).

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

Users never see the transcript: it is kept on the server only for the LLM. After a meeting,
`GET /meeting/:id/outcome` returns the AI summary, the tasks/events approved from it and the
proposals still pending. The transcript, audio and ZIP routes under `/pilot/:id/` (`streaming`,
`transcripts`, `export.zip`, `audio`, `clock-audio`, `s02-shadow`, `demo`) answer 404 unless
`MULTITRACK_TRANSCRIPT_ACCESS=true` is set (ASR QA / debugging, including `?qa=1`).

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
MultiTrack room with live ASR configured and set `FAST_LLM_API_KEY` or the shared key for the
selected provider (`GEMINI_API_KEY` or `DEEPSEEK_API_KEY`). See the DeepSeek profile example in
[.env.example](../../.env.example).
The call toolbar opens the meeting summary. To request advice, turn on the mic, say
“Trợ lý ơi” followed by the full project question, then pause briefly. The AI panel shows
the recognized request and the answer to the admitted participants.

With meeting insights enabled, the shared AI queue runs up to three jobs at once,
so a recap, a proposal analysis, and a project advice request can run in parallel.
To use the same model for all three, configure both profiles for `deepseek-flash`
with the shared `DEEPSEEK_API_KEY` as shown in [.env.example](../../.env.example).
Recap and advice use `fast`. Proposals can use `fast` or `deep` based on the live
analysis settings and the router, so both profiles need the same model ID.

Live Analyze submits pending final transcript revisions in bounded batches.
At most four preceding excerpts, up to 2,000 serialized characters in total,
can accompany a batch as background. The worker caps selected workspace
records separately and requires proposal citations from the new evidence.
An oversized prompt is reduced before inference by dropping background and
splitting the batch. Rejected or deferred revisions stay pending and only
successfully processed revisions are acknowledged. Analyze now uses the same
rules and skips the provider when no new transcript is pending.

In **Projects → Documents**, upload a searchable PDF, DOCX, or UTF-8 TXT file
(up to 5 MiB per file and 20 files per project). Run `uv sync --locked` to install
the document parser. The source files and search index are stored in
`runtime/documents/projects.sqlite3`, with access controlled by project membership.
In a MultiTrack meeting, ask “Trợ lý ơi, theo tài liệu…” or mention a filename with
its extension. The advice panel links to each cited file and identifies its page,
paragraph, or line. Document excerpts are scoped to that request.

