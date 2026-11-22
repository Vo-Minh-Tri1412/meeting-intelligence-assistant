# Phase3.1 — six-browser pilot setup

For the primary-mode worktree use [Multi-track primary pilot](MULTITRACK_PRIMARY.md). The six-account configuration and route instructions below describe the earlier pilot.

Use the integration worktree `C:\file\mia-phase3-1-integration`, based on fetched origin/main6e47090. The investigation worktree is `C:\file\mia-participant-tracks-phase3-1`. Neither is deployed. Production flags remain OFF unless explicitly set in a separate operator process/build.

## Existing dependencies and local launch

Existing Windows Node24/Chrome and original MIA Python3.12 `.venv` were used. Integration frontend `npm ci --ignore-scripts --no-audit --no-fund` installed250 dependencies already declared/locked by current main, including gsap/motion absent from old runtime. No package.json/lock change or new dependency was added. Backend uses an existing node_modules junction locally. A different machine should install existing locked backend/frontend dependencies in its isolated checkout; models/runtime configuration are separate and are never in this ZIP/Git commit.

Local backend, with existing MongoDB and normal session/account configuration:

```powershell
Set-Location C:\file\mia-phase3-1-integration
$env:PORT='8010'
$env:FRONTEND_ORIGIN='http://127.0.0.1:3010'
$env:MULTITRACK_CAPTURE_ENABLED='true'
$env:MULTITRACK_RUNTIME_VENV='C:\file\meeting-intelligence-assistant\.venv'
$env:MIA_ASR_MODELS_DIR='C:\file\VAD_ASR_Diarization\ASR_Benchmark\Models'
node apps/backend/app.js
```

Separate frontend shell:

```powershell
Set-Location C:\file\mia-phase3-1-integration\apps\frontend
$env:VITE_MULTITRACK_CAPTURE_ENABLED='true'
$env:VITE_API_BASE_URL='http://127.0.0.1:8010'
& ./node_modules/.bin/vite.cmd --port 3010 --strictPort
```

Log in normally. Create a separate pilot meeting as its owner; open **`/meet/<meeting-id>?multitrack=1`**, not `/meeting/...` (the normal AI meeting page). Owner enters six exact authenticated account emails including their own. Each participant opens this same experimental URL, presses Join audio meeting, grants their own mic permission and explicitly authorizes recording. A browser permission grant does not replace recording consent. No manually recorded/uploaded microphone files are needed.

For the first real pilot use~60s and review capture rates/channels first. Current raw quota512MiB/meeting; maximum recording duration15min/epoch is an upper admission limit, not permission to exceed aggregate quota. Keep free disk reserve20GiB because originals, derivative and ZIP snapshots occupy additional disk. Source rates>48k and current8k derivative handling remain explicitly blocked for ASR; original capture/export still works. Do not relabel these unsupported native cases COMPLETE.

## Remote HTTPS and TURN

For six remote users, provide a trusted HTTPS origin and same-origin backend/WebSocket proxy. Non-local insecure HTTP cannot reliably acquire getUserMedia; localhost is the local testing exception. See [MDN getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia). Do not bypass certificate warnings or disable browser security.

For a single-origin pilot build, unset VITE_API_BASE_URL before build so it uses the actual HTTPS page origin:

```powershell
Set-Location C:\file\mia-phase3-1-integration\apps\frontend
Remove-Item Env:VITE_API_BASE_URL -ErrorAction SilentlyContinue
$env:VITE_MULTITRACK_CAPTURE_ENABLED='true'
& ./node_modules/.bin/vite.cmd build
```

The current-main backend already serves frontend/dist. Reverse proxy example for an operator-owned host (template only; not installed/deployed here):

```nginx
# http context
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
    listen 443 ssl;
    server_name PILOT_HOST;
    ssl_certificate     /OPERATOR/PATH/fullchain.pem;
    ssl_certificate_key /OPERATOR/PATH/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:8010;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 120s;
    }
}
```

Set backend FRONTEND_ORIGIN to the actual `https://PILOT_HOST`; use normal configured SESSION_SECRET/DB/session store. Do not reuse the technical harness identity middleware for real users.

Cross-network ICE may need TURN; local connected peers do not validate remote NAT traversal. Experimental rtcConfig now issues one-hour per-account HMAC-SHA1 TURN REST credentials, keeping the shared secret server-side. See [MDN RTC configuration](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/RTCPeerConnection) and [coturn's own authentication/network documentation](https://github.com/coturn/coturn/blob/master/README.turnserver).

Operator coturn template:

```ini
listening-port=3478
tls-listening-port=5349
realm=TURN_HOST
fingerprint
use-auth-secret
static-auth-secret=OPERATOR_PRIVATE_SECRET_AT_LEAST_32_CHARACTERS
cert=/OPERATOR/PATH/fullchain.pem
pkey=/OPERATOR/PATH/privkey.pem
min-port=49160
max-port=49259
user-quota=12
total-quota=120
# If NAT requires it: external-ip=PUBLIC_IP/PRIVATE_IP
```

Allow3478 UDP/TCP,5349 TLS/TCP and the configured UDP relay range through the actual firewall/NAT; use a publicly reachable TURN host/certificate. Server environment (private secret supplied securely, never committed):

```powershell
$env:MULTITRACK_TURN_URL='turns:TURN_HOST:5349?transport=tcp,turn:TURN_HOST:3478?transport=udp'
# Set MULTITRACK_TURN_SHARED_SECRET privately to the same coturn REST secret.
$env:MULTITRACK_FORCE_RELAY='true' # diagnostic pilot to verify actual relay
```

Verify selected candidate pairs are relay via browser WebRTC diagnostics for all30 directed peer connections. Then choose the agreed relay/all policy for the real pilot. No public HTTPS/TURN server or real remote connectivity was configured/tested in this task. Secret expiry is within the current15min recording budget; reconnect gets a fresh authenticated socket/config.

## Pilot walkthrough and export verification

1. Confirm six distinct sessions, six recording indicators and five connected peers/client. Each person speaks a unique short phrase; include overlap and one consented disconnect/rejoin. Recording ownership remains unverified speaker identity.
2. For reconnect, retain old epoch as incomplete if no final flush. Rejoin and explicitly authorize a new epoch; never manually concatenate epochs. More than six epoch artifacts is legitimate; require six valid participant sources, not an invented fixed file count.
3. Owner End Meeting: clients flush, FINALIZING bounded10s, batch runs once. Observe missing permissions, gaps and failed tracks. A non-owner must be rejected. Repeat End must not create another job.
4. Download `/pilot/<meeting-id>/export.zip` using the logged-in owner UI. Audio for another participant is owner-only; a participant may access their own WAV, not someone else's raw mic. Status/transcript requires roster authorization. ZIP remains available after native failure.
5. Unzip into a new private directory. Open `artifact_manifest.json`: paths are **ZIP-root relative**. Verify every `audio/<track-id>/original.wav` exists, SHA256 matches, rate/channels/sample count match source ledger. The verifier below opens all defined references. Do not interpret number of WAVs as proof of separate physical microphones; confirm each person's unique phrase and absence/presence of leakage by listening separately.
6. Open `<track-id>/transcript.json` and `.txt` for each available source. `audio_source.file`, `individual_transcript`, `raw_s02_reference.file` resolve from ZIP root. `native_result.text` is unchanged S02 output, before cross-track merge. Crop bounds are not word timestamps. Missing/failed output is explicit; no substitution.
7. Open `merged_transcript.json`/`.txt`, `processing_report.json` and `synchronization/revision-*.json`. Until real evidence is accepted, expect BLOCKED_UNVALIDATED_SYNCHRONIZATION and source-relative unsynchronized_segments. Even HIGH confidence text does not establish clock sync.

Audio chunks and WAV are the original float32 client capture. The PCM16/16k native working copy has a separate name and never replaces originals. Input manifest's job=QUEUED is a frozen capture-time snapshot; processing_report is current batch status. COMPLETE there means native per-track processing completed, not that synchronization or real-pilot gates passed. Exported input_manifest is a path projection; artifact_manifest retains SHA256 of the unchanged internal frozen input manifest.

## Clock evidence

See SYNC_EVIDENCE.md. Operator can upload the JSON from the finalized room's “import verified clock evidence” section, or authenticated POST `/pilot/<id>/synchronization`. This creates new immutable evidence/merged revision, never reruns S02 or overwrites original transcripts. Segments outside validated anchor range remain blocked; no extrapolation.

## Failure recovery and retention

If permission is denied: recording must not start; user enables permission voluntarily and rejoins. If transport fails: inspect old epoch/report, use a fresh epoch; never replay uncertain source into the old track. If native fails: download original audio/chunks/report; partial native JSONL is retained. If restart interrupted native job: BLOCKED_RESTART, no automatic inference replay; preserve its directory and use a separately versioned diagnostic attempt after investigating. If evidence saved but remerge fails: keep evidence revision, inspect error, rerun the clock-only remerge only into a new revision; never overwrite a completed revision.

Storage: `C:\file\mia-phase3-1-integration\runtime\multitrack\<meeting-id>`. Target retention24h, enabled-service minute/startup cleanup; active jobs/exports can defer deletion; service-off files remain until cleanup resumes. Owner DELETE `/pilot/<id>/recordings` removes terminal pilot originals/derivatives/exports, retaining a deletion tombstone. Only perform deletion after the agreed evidence retention/export procedure. Runtime/private_evidence are ignored by Git. No real recording was captured or uploaded during preparation.
