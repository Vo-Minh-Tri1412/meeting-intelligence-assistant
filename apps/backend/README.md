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
```

Default port: 8000. Start the Python audio API separately on 8001.
`POST /meeting/join` verifies the password before claiming an empty participant slot.
Socket room entry checks MongoDB membership; signaling/chat are scoped to the joined room.
The current peer design admits two connected sockets. Account expiry clears frontend auth
state before returning to login; disconnect/reconnect recreates room signaling.

Node tests use fixture repositories/sockets to exercise authorization, slot-claim failure and
missing Redis. They do not require a real MongoDB server or physical audio/video devices.
