# Multi-track storage and ASR, Master Phase 2

**Rollout is blocked.** This implementation targets the single-backend pilot in the integration checkout based on `f8b3d8e`. New primary capture epochs use segmented storage. The capture and primary rollout flags retain their existing defaults. Existing recordings are never converted in place.

## Contracts and ownership

| Item | Contract and implementation |
|---|---|
| Identity | A meeting contains participants, session-bound speaking turns and independent track/recording epochs. The trusted resolver selects the track. A request never supplies a physical source path. Account identity identifies the recorder. Vocal identity remains unverified. |
| Logical source | Interleaved Float32 little-endian at AudioContext graph rate, one or two channels. All source intervals are half-open frame intervals. No extra audio is replayed on rotation. `track.bytes` counts recorded payload, `highEnd` is the greatest indexed frame end. They can differ at gaps. |
| Raw files | Each epoch owns `seg-<first-sequence>.pcm` and `source.sqlite`. Each commit records original sequence, source first/count, byte count, SHA-256, graph frame when available, physical segment and byte offset. Start a new file at the configured size, at a discontinuity, or after 1,024 chunks. Metadata belongs to the parent meeting, turn, track and epoch. |
| Seal | At End, a separate Node worker opens the index read-only and verifies each committed extent, sequence, digest and EOF. The frozen track includes segment IDs, frame bounds, bytes, opening graph frame and SHA-256. Complete tracks also carry a virtual WAV digest. A server restart reconciles an interrupted capture as incomplete. |
| Reads | `sourceReader.js` exposes `location`, `readChunk[Async]`, `readRange`, `wavBytes` and `wavStream`. `SegmentIndex.range` seeks by indexed sample. `store.pin(meeting,track)` selects a generation and protects the read against owner removal. Release in `finally`. Legacy chunks and the historical pilot's canonical Float32 WAV header have adapters. Missing bytes raise an error. Recorded zeros are ordinary verified payload. |
| Discontinuities | Worklet positions follow graph frames. A forward jump flushes buffered audio and resumes at its original graph position. Ends with absent input retain unknown-tail evidence. A backwards jump or overrun stops the epoch. Missing ranges, pending capture, out-of-grant time and recorded silence have different meanings. S01 can restart context on an indexed graph gap within the same grant. It never feeds samples across that gap into the same recognizer state. |
| S01 | Per-track FIR history, VAD, decoder and revision counters live in Python. A retained file handle seeks to the next committed extent. EOF belongs to the utterance/epoch or explicit discontinuity. Verified archived frames can also cross IPC. After one worker loss the live worker replays contiguous runs from the beginning, checks the published revision sequence and checkpoint, suppresses replay publication and resumes. Changed output, missing input or repeated failure is reported as BLOCKED. Gap recovery freezes the contiguous finalized watermark at the first unavailable sample. |
| S02 | New complete tracks are read by `readSource.mjs` from the frozen index. Batch verifies the canonical WAV hash over header and payload, then converts with the existing libsndfile PCM16 path. A private working derivative feeds the original downmix/resampling, VAD and disjoint S02 crops. Large local PCM16 derivatives have a bounded block reader separate from the public upload cap. Recovered runs keep original offsets. Per-crop native input digest, model text and provenance remain in Batch artifacts. |
| ML and clock | Existing signed cursor, revision and grant contracts stay in force. Source storage generation is independent of clock revision and transcript cursor. Clock windows retain historical sequence selection, WAV bytes, SHA-256 and source bounds. A valid contiguous watermark cannot advance across missing audio. The snapshot also reports saved and processed source endpoints. |
| Playback and ZIP | Host/moderator permissions are checked before opening a reader. A complete track generates WAV/RF64 on demand, including single HTTP byte-range 206 responses. Segmented ZIPs contain original segment payloads, per-track source-index JSONL, playable audio and results. Incomplete tracks export verified runs with explicit gaps. Streaming journals, Batch checkpoint results and clock evidence are retained. HTTP downloads own a temporary ZIP until completion/disconnect. Registered transient exports are cleaned after restart when no recovery/audit hold applies. |
| Artifacts | Raw and index are canonical. Verified archives are a second representation; raw stays in place. PCM16 scratch and temporary downloads are reconstructible. Historical WAVs, ZIPs, frozen manifests, clock evidence and recovery artifacts retain their existing paths. Interrupted unrecognized derivatives/candidates should be inventoried and retained for investigation. |

## Durability and crash boundary

`CaptureStore.persistChunk` serializes per-track writes. Before admitting a range it verifies consent/grant binding via the service, source coordinates, size, finite samples, digest, reservations and quota. The append position must equal the indexed end. The writer flushes PCM before committing its row with SQLite WAL and synchronous FULL. ACK is returned after the commit. A complete index row can therefore survive the loss of its ACK. Matching retries return the committed identity after checking its bytes. A conflicting retry fails. Bytes left by a stopped append are never certified by file size. Startup flags an extra physical tail and verifies contiguous runs independently.

Metadata publication flushes the temporary file before renaming. On Windows a short bounded retry handles transient sharing errors. Process-exit tests cover append, data sync, index/commit, rotation and manifest publication. This establishes process-restart behavior on the tested machine. It does not establish power-cut ordering of NTFS directory entries, drive caches, or two-failure-domain capture durability. One backend or offline operator owns a store via an OS-released SQLite exclusive lock.

## Capacity and scheduling

Defaults are 45 seconds/segment, 10 GiB recorded payload/meeting, 30 GiB recorded payload/store and 64 MiB physical free-space floor. Set `MULTITRACK_SEGMENT_SECONDS` (1–120), `MULTITRACK_MEETING_BYTES`, `MULTITRACK_TOTAL_BYTES`, `MULTITRACK_MIN_FREE_BYTES`, `MULTITRACK_INDEX_BYTES_PER_TRACK` (128 MiB default), `MULTITRACK_DERIVATIVE_BYTES` and `MULTITRACK_RESERVE_SECONDS` for the isolated pilot. Index size is checked every 64 inserts. Recorded throughput is `sample_rate × channels × 4` bytes/s for each active mic. At 48 kHz mono this is 691,200,000 bytes per active mic-hour. Listeners add no source reservation. The operator status includes active byte rate, available payload, derivative capacity, projected seconds and a low-headroom state.

Physical free bytes include other applications on the volume. Source quotas are logical. Index, SQLite WAL, verified archives, backup, temporary Batch scratch, concurrent export, OS allocation and orphan candidates also consume disk. Reserve headroom for active recording before starting a derivative. A reserve is not an OS filesystem quota. Multi-process writes from unrelated applications can still exhaust the volume. ZIP build/download reservations and the raw budget are separate. While another meeting captures audio, export hashing and ZIP output yield according to `MULTITRACK_EXPORT_BYTES_PER_SECOND` (4,000,000 default) and recent server ACK pressure (`MULTITRACK_ACK_PRESSURE_MS`, 25 ms default). Offline archive work refuses an active capture root and uses one compressor with configurable I/O pacing and CPU share. Batch start yields to a streaming backlog above `MULTITRACK_BATCH_BACKLOG_SECONDS` (2 s by default). For pilot prewarming, set `MULTITRACK_S01_PREWARM=true` with the existing primary flag in the isolated service process. The shared worker can warm before the first microphone starts.

## Archive, backup and restore

Use a stopped **isolated** pilot, terminal Batch state, an existing capture root, Node 24 with Zstd/SQLite, and the documented Python environment. All operations below are local trusted-operator commands. The offline entry point takes the root lock and checks quiescence. It creates no web-accessible storage endpoint.

```powershell
node experiments/participant_tracks_phase3_1/storage_maintenance.mjs shadow $captureRoot $meetingId $trackId
node experiments/participant_tracks_phase3_1/storage_maintenance.mjs publish $captureRoot $meetingId $trackId
node experiments/participant_tracks_phase3_1/storage_maintenance.mjs backup $captureRoot $meetingId $newPrivateBackup
py -X utf8 experiments/participant_tracks_phase3_1/storage_backup.py restore $newPrivateBackup $newPrivateRestore
```

For a stopped, sealed pilot, `node experiments/participant_tracks_phase3_1/storage_maintenance.mjs cleanup-scratch $captureRoot $meetingId` inspects registered PCM16 working directories. Cleanup checks the marker, track identity, directory contents and the producer's OS lock. Holds preserve the directory. Unrecognized temporary files remain available for inspection.

Each sealed raw segment has independently decodable Zstd frames with an application-level seek index. The verifier reopens candidates, validates archive and source hashes, crops and byte counts, and resolves frames through the persisted reader index. Exclusive same-volume link publication installs the immutable generation-1 pointer. A competing publisher cannot overwrite it. A file name alone never certifies a candidate. Failed or unpublished candidates retain the raw fallback. Reader handles pinned to generation zero remain usable. Raw fallback rechecks the requested digest and records degraded archive health. `MULTITRACK_ARCHIVE_BYTES_PER_SECOND` defaults to 4,000,000 and `MULTITRACK_ARCHIVE_CPU_SHARE` to 0.5 of one core.

Provision a separate 32-byte key, base64 encoded in `MIA_STORAGE_BACKUP_KEY`, through the operator's secret store. Escrow it on a separate failure domain. Restore into a new private directory. The backup command uses authenticated AES-GCM payloads and an encrypted member manifest, takes a consistent SQLite backup for each DB including committed WAL rows, and includes original source, indexes, frozen metadata, gaps, clocks, transcript journals and cursor-key settings. Logs and public ZIPs omit the secret. The offline restore publishes its output only after checking every authenticated member and digest. Validate the restored tracks through the production reader and compare logical journal contents. `archive_restore_smoke.py` runs this drill on a private copy, with a disposable key.

**Destructive raw GC is blocked in code.** No archive state authorizes removal. The single-volume restore drill verifies software behavior. Independent medium recovery and a physical-failure RPO/RTO remain open. Offline backups protect sealed input through the selected snapshot. The open-epoch tail is outside that snapshot. A corrupt archive with no retained valid raw or backup is a data-loss condition.

## Reproduction and physical pilot

Use the environment in `REPRODUCTION.md`, including the existing venv, model directory and `MIA_VAD_ASR_SOURCE_ROOT`. Run commands from the MIA integration root. Use an unused loopback port pair for each browser run; the fixture harness currently binds 19031/19032. Keep native captures, private backup keys and raw measurements out of public artifacts.

```powershell
node --test --test-concurrency=1 apps/backend/tests/*.test.mjs apps/frontend/tests/*.test.mjs
node experiments/participant_tracks_phase3_1/storage_profile.mjs baseline full 6 30 48000
node experiments/participant_tracks_phase3_1/storage_profile.mjs segmented full 6 30 48000
node experiments/participant_tracks_phase3_1/duration_probe.mjs paced 3000 45
node experiments/participant_tracks_phase3_1/duration_probe.mjs accelerated 14400 45
node experiments/participant_tracks_phase3_1/native_state_probe.mjs
node experiments/participant_tracks_phase3_1/run_native_smoke.mjs
node experiments/participant_tracks_phase3_1/browser_smoke.mjs 6
```

`storage_profile.mjs` uses paced fixture samples, identical inputs across layouts, and local monotonic stage durations. Modes are capture, replay (committed samples released at source cadence), and full. `MIA_PROFILE_WARM=1` runs warm-up separately. Preserve per-chunk times, live-only PARTIAL and FINAL populations, time to first partial, per-track cursors, CPU/RSS, event-loop delay and post-End drain. Browser measurements use clock fits with uncertainty and journal-observer timing. Client ACK RTT and worklet-to-main graph lag are separate local observations. Byte-allocation accounting uses Windows FileStandardInfo with device/inode deduplication.

For physical acceptance, use the existing `MULTITRACK_PRIMARY.md` checklist. Add sustained cross-segment speech, long pauses, separate networks, worker termination, quota pressure, evidence-backed acoustic clock calibration, intermediate ML requests and a 50–60 minute recording on physical devices. Validate both ends of each gap, full-length playback, ZIP seek, Batch crop hashes, denied participant reads and restored recordings. Track-level ownership does not establish the identity of the voice. Independent verified reference text is required for WER/CER.
