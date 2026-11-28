# Multi-track primary pilot

This guide applies to the integration worktree. The older pilot instructions describe the query-string and fixed-roster workflow. Production rollout is off. Physical validation is outstanding.

Current primary storage, runtime switches, S01 recovery, quota limits and on-demand exports are documented in [STORAGE_PHASE2.md](STORAGE_PHASE2.md). The per-chunk storage details below describe the pre-migration pilot and historical layout. See [STORAGE_PHASE2_ACCEPTANCE.md](STORAGE_PHASE2_ACCEPTANCE.md) for the current test verdict.

## Local startup

Use a dedicated pilot Mongo database and normal authenticated MIA accounts. Supply the Mongo variables read by `apps/backend/config/settings.js`. Use an empty local capture directory and record its path for restart. Start the existing backend and frontend in separate PowerShell instances. For a remote microphone, use the approved HTTPS origin, session configuration and TURN service.

```powershell
Set-Location C:\file\mia-phase3-1-integration
$env:MONGODB_URI='mongodb://127.0.0.1:27017/'
$env:MONGODB_DATABASE='mia_isolated_primary_pilot'
$env:PORT='8010'
$env:FRONTEND_ORIGIN='http://127.0.0.1:3010'
$env:MULTITRACK_CAPTURE_ENABLED='true'
$env:MULTITRACK_PRIMARY_ENABLED='true'
$env:MULTITRACK_MIC_CAPACITY='2'
$env:MULTITRACK_STORAGE_ROOT=Join-Path $env:LOCALAPPDATA ('mia-pilot-'+[guid]::NewGuid())
$env:MULTITRACK_RUNTIME_VENV='C:\file\meeting-intelligence-assistant\.venv'
$env:MIA_ASR_MODELS_DIR='C:\file\VAD_ASR_Diarization\ASR_Benchmark\Models'
node apps/backend/app.js
```

```powershell
Set-Location C:\file\mia-phase3-1-integration\apps\frontend
$env:VITE_API_BASE_URL='http://127.0.0.1:8010'
& ./node_modules/.bin/vite.cmd --host 127.0.0.1 --port 3010 --strictPort
```

Default raw budgets are 10 GiB per meeting and 30 GiB for the store. Set `MULTITRACK_MEETING_BYTES` and `MULTITRACK_TOTAL_BYTES` for the admitted workload. Five 48 kHz mono float32 devices require 3,456,000,000 original bytes per hour, plus space for WAVs, derivatives and exports. Each epoch is bounded by RIFF size, disk quotas and 100,000 chunks. Browser chunks are about 100 ms. Grant limits assume one backend process per capture store.

## Capture and permission lifecycle

Creation persists mode, mic capacity and the S01 selection. All room entry uses `GET /meeting/:id/capture-mode` and `/meet/:id`. An absent historical mode resolves to Legacy. Legacy uploads with a Multi-track meeting ID are rejected. A user joins the roster by account, approved project access, or meeting ID and password. Creating a listener does not allocate a decoder.

On Socket.IO the sequence is `pilot:join → request-turn → approve-turn → start → chunk → flush` (all events use the pilot prefix). Consent and grant precede capture. The server binds an approval to the meeting, account, socket and turn. Each start creates a track UUID and recording epoch. Finishing, disconnecting or revoking ends the grant. Rejoin requires a new grant. The authenticated host can designate a moderator using `POST /meeting/:id/moderators` with `{"participant_id":"member@example.test","enabled":true}`. The account identifies the microphone owner. Speaker identity remains unverified.

| Permission | Principal |
|---|---|
| SPEAK | Consenting member with current session-bound approval |
| VIEW_TRANSCRIPT, EXPORT_RESULTS, download audio | Host or designated moderator |
| REQUEST_TRANSCRIPT | Explicit bearer service scoped to the requested meeting |
| Submit clock evidence, retry Batch, delete capture | Host |

Each original float32 chunk has a sequence, first sample, frame count, size and SHA-256. ACK follows fsync of PCM and ledger. Identical retries are idempotent. AudioWorklet credits, a bounded local backlog and per-track write queues limit outstanding work. S01 reads committed files in a separate process. At most twice the configured server mic capacity can be decoding or draining previous turns. Excess ASR work reports BLOCKED_OVERLOAD while PCM capture continues. Failure is surfaced when the bounds are exhausted.

In the standard call UI, a PCM chunk whose ACK times out on all three sends can trigger `pilot:recover-capture` while the same socket is still in the open meeting. The server retires that socket's old open-mic grant and recording epoch and grants a replacement turn. Committed PCM remains in the old track for Batch S02. The old track is incomplete because the final sample is unknown. The new track starts at sample zero with its own epoch and clock. Retrying the recovery request returns the same replacement grant. The browser attempts one rotation until the new track receives a valid PCM ACK. Mic off and meeting End take precedence over recovery.

## Clock and streaming contract

Meeting time zero is the creation of the server capture registry. A worklet supplies its first graph frame. Periodic round trips associate source sample positions with the server clock. The model stores offset, drift, observed interval and uncertainty. Browser graph time advances in render quanta. Device input delay and acoustic propagation require an independent reference. [W3C Web Audio clock definition](https://www.w3.org/TR/webaudio-1.0/#dom-baseaudiocontext-currenttime)

For validation, mark at least five shared audible events with absolute sample positions and annotation uncertainty. Two endpoints fit the slope; the interior observations check the fit. See `SYNC_EVIDENCE.md` for the evidence JSON. In an active meeting, retrieve contiguous committed audio with `GET /pilot/:id/clock-audio/:track?first=0&last=49` (inclusive chunk indices). Capture the response WAV and headers `X-Audio-SHA256`, `X-Source-Start`, `X-Source-End`. Add `source_window` and `reference_window`, each containing `first,last`, to the host's `POST /pilot/:id/synchronization`. For finalized recordings use the complete original WAV hashes. Include the reference epoch itself. Both pipelines use the saved fit and uncertainty inside the evidenced interval. Preserve the original calibration file with the export.

The `streaming_s01` journal stores `meeting_id` (also scoped by journal), `participant_id, turn_id, track_id, recording_epoch, segment_id, revision, status, text, source_sample_start, source_sample_end, source_sample_rate, source_provenance`. Projected views add `start_ms, end_ms, clock_status, uncertainty_ms`. PARTIAL has a provisional end. FINAL uses the exact VAD utterance crop. Upsert by segment and revision. A PARTIAL with `disposition=RETRACTED` withdraws a provisional display and can reference the replacing segment in `superseded_by`. Raw revisions remain available. An unvalidated coordinate may be estimated or null. No word or sentence alignment is inferred.

## ML request API

Set `MULTITRACK_ML_SERVICES` to a JSON array of objects with `identity`, `sha256` (lowercase hex digest of a randomly generated bearer credential), and `meetings` (explicit meeting UUIDs). Keep the bearer value on the ML service. Use HTTPS off localhost. The API reads existing S01 results on demand. It performs no inference or semantic analysis.

Send JSON to `POST /pilot/:id/ml/snapshot` with `Authorization: Bearer <credential>`. Example requests:

```json
{"start_ms":10000,"end_ms":30000,"policy":"FINAL_ONLY","wait_ms":750,"request_id":"window-17"}
```

```json
{"since_cursor":"<previous next_cursor>","policy":"FINAL_ONLY","request_id":"poll-18"}
```

Windows are half-open. The default policy returns FINALs. INCLUDE_PARTIAL opts into replacement and withdrawal. A request ID replays the saved response; changed arguments return 409. Waiting is bounded to 3000 ms. Cursors are signed, tied to meeting, identity, clock revision and policy. After a calibration revision, request a fresh window. Each page considers up to 1000 revisions. Follow `next_cursor` while `has_more`; after the last page it retrieves new meeting-wide revisions. Sort combined pages by start time, track and segment.

Responses contain `request_id, meeting_id, namespace, policy, window, status, coverage, segments, unmapped_segments, overlap_policy, has_more, next_cursor`. Mapped utterances retain their complete bounds, with window intersection flags. Unmapped rows have unknown window membership. Relevant grants without captured audio remain visible. Track coverage includes persisted/processed/finalized samples, validated intervals, processing watermark and known gaps. Incomplete coverage returns PARTIAL. The watermark advances through verified silence. Access logs store identity, time and mode.

## Batch, exports and recovery

End Meeting allows ten seconds for final flush. Finalization verifies hashes and EOF. Recovery builds a WAV for each independently verified contiguous run. Missing ranges are half-open sample intervals with a nullable end for an unknown tail. Never concatenate incompatible epochs. S02 processes valid original or recovered runs independently. The `batch_s02` rows preserve the input crop, source ID, offsets and raw model result. Disjoint windows are at most 20 seconds, with an explicit 120-second parent guard. Accuracy near partition edges, unsupported rates and longer crops require further validation.

After End, Batch feeds the existing VAD from the verified audio derivative and decodes its crops with S02. The job loads one S02 recognizer on the first crop and reuses it across tracks. Each track or recovered run starts with a fresh VAD, and each crop creates its own native decode stream. Tracks are processed sequentially in one worker under the Windows 3 GiB process cap. A primary meeting seals each completed track attempt. A host can `POST /pilot/:id/batch/retry` after BLOCKED_RESTART or BLOCKED_CAPACITY. On retry, the worker reuses sealed tracks and creates new attempts for unsealed tracks. Retain the entire directory including SQLite/WAL, ledgers and checkpoints when investigating an interruption. Backend restart finalizes an interrupted meeting as incomplete.

Host/moderator ZIP access uses `GET /pilot/:id/export.zip`. Available artifacts include original chunks, complete/recovered WAVs, capture/turn manifest, gap and hash reports, raw S01 revision events (combined and per track) and delivered snapshots, S02 raw JSONL and individual JSON/TXT, merge outputs, and clock revisions. An incomplete merge identifies unprojected rows. Prior ZIPs remain on disk. Service automatic expiration is disabled. Explicit owner deletion requires terminal processing and idle export.

## Physical pilot checklist

1. Use two physically independent devices and consenting accounts. Create a fresh room through the normal UI. Test Room, ID, invitation and Copy Link, including conflicting query parameters. Check historical host playback and rejection of a conflicting Legacy upload.
2. Authorize and record each mic for at least 60 seconds. Include alternation, overlap and silence. Inspect committed PCM before End. Record device configuration, network, acoustic distances and at least five shared reference events covering the tested interval.
3. Submit independent clock evidence while the meeting is active. Request overlapping ML windows, cursor updates and provisional revisions. Compare projected bounds, uncertainty, overlap and capture-to-publication latency against the independent reference.
4. Join a listener late, exhaust the mic limit, revoke permission, interrupt one network and reconnect. Check grant revalidation, retained hashes, missing spans, pending coverage and access denial for raw audio, socket data, transcript and ZIP.
5. End and audit the downloaded ZIP. Inspect the S01 and S02 outputs independently. Repeat with six devices/networks, a larger listener room and a 50–60 minute wall-clock meeting. Use a separate fresh meeting for a process restart. Record CPU, memory, missing samples, watermarks, latency and Batch duration. WER/CER requires independently verified reference text.
