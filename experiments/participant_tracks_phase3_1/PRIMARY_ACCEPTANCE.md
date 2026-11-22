# Primary pilot evidence and release decision

**BLOCKED for rollout.** The source under test is the uncommitted integration worktree based on `f8b3d8e`. Test services used fixture identities and separate capture directories. No production listener, Mongo migration, tunnel deployment, merge or push was required. The root runtime configuration was left intact. No physical microphone, independent clock reference, human consent session or reference transcript was available for acceptance.

| Gate | Verdict | Changed entry points and evidence | Open acceptance or regression |
|---|---|---|---|
| 1. Mode | BLOCKED | `data/meets.js:captureSettings/storeMeetId`, `controllers/meetingJoin.js`, `controllers/captureMode.js`, `MeetingRoomEntry`, workspace create form, Legacy media admission. Normal URL and conflicting query exercised in Chrome with the production resolver and an injected meeting record. | No disposable authenticated Mongo-backed create → invitation → Join by ID → Copy Link run. Historical records without a mode retain Legacy. |
| 2. Security and grants | PASS for exercised server paths | `multitrack/turns.js`, `service.js:register`, meeting/media/live REST and protected Socket.IO rooms, Python completed-audio recipient check. Socket and HTTP tests deny unauthorized start, cross-session upload, revoked grant, historical transcript/audio, streaming read, ZIP and ordinary cookie at ML endpoint. A 100-account fixture issued five approvals and created zero tracks for listeners. | Single backend instance. WebRTC is peer-to-peer; capture authorization and recording download control are enforced at the server. Production identity configuration and a full-room remote media load test remain unverified. |
| 3. Capture | BLOCKED for physical acceptance | `MultiTrackCapture`, AudioWorklet credit queue, `CaptureStore.persistChunk/finalize`, `recoverRuns`. Two and six Chrome renderers saved at least 60 s/active mic; one additional interrupted epoch was retained. A 3600 s accelerated test wrote 28,800,000 mono samples, verified the WAV and crossed 900 s in one epoch. | First six-browser S01 attempts overflowed the bounded queue. Async durable writes and an additional bounded worklet backlog were implemented. Finite capacity, IO latency and quotas still matter. No long wall-clock capture with real microphones. |
| 4. Clock | BLOCKED | `clockFit/project`, `clockWindow`, `ingestEvidence`, protected evidence intake and Batch projection. Active two-track fixture exercised reference hashes, held-out observations, overlap, nonzero uncertainty and interval clipping. | Physical onset and device latency remain unverified. Intervals outside validated regions cannot be merged. Sample discontinuities or uncertainty at adjacent validation boundaries can leave a window PARTIAL. |
| 5. S01 | BLOCKED for real-time acceptance | `multitrack_stream.py:SourceResampler/Track`, `streaming.js:StreamingWorker/StreamingJournal`. Six socket fixtures finished with 71 PARTIAL and 17 FINAL revisions; all 17 latest segments were FINAL. Browser capture and publication were measured separately below. | Six-browser backlog reached about 28–31 s per active mic. On continuous fixture speech finality often waits for EOF. Real microphone latency, accuracy and simultaneous load remain open. |
| 6. ML | PASS for authenticated fixture contract | `snapshots.js:serviceIdentity/snapshot`, `StreamingJournal`. Open-meeting tests covered overlaps, late FINAL, late join, missing approved source, policies, idempotent concurrent requests, restart replay, cursor scope and calibration revision semantics in the contract. Actual ML HTTP request during Chrome capture returned PARTIAL with seven relevant epochs in the six-browser run. | A real ML client with independently validated device time is untested. A consumer must process pagination, clock conflicts and revisions. |
| 7. Batch | PASS for native fixtures | `batch.py:transcribe/run`, `resumable_batch.py:track_attempt/run_primary`, `BatchJobs`. Six Socket.IO inputs produced six immutable individual transcripts and 17 S02 segments. A restart test reused a sealed fixture checkpoint. Native recovered-run smoke processed both sides of a missing span. | Six-track combined run took 118.66 s, peak native child private commit 1,104,252,928 bytes. Includes per-track worker startup and concurrent test workload. 8 kHz adapter, >48 kHz input, >120 s parent crops and partition-edge accuracy have limits. |
| 8. Export | PASS for inspected archives | `store.js:bundle/report`, `zip.js`, `zipReferences.js`. Native two-pipeline ZIP contains original PCM, S01 history and separate S02 outputs. Auditor opened 1,680 references in 747 entries with zero unresolved. The PCM comparison was byte-exact on all six tracks. A fresh export on an isolated copy with the final per-track S01 writer contained 753 entries, 1,686 resolved references and six per-track files totaling the same 88 journal revisions. | Large ZIP64 offsets/counts, physical clock evidence and power loss at filesystem metadata updates remain unqualified. Explicit owner deletion is destructive. |
| 9. UI | PASS for exercised Chrome workflows | `MultiTrackRoom.jsx`, `MeetingRoom.jsx`, `Workspace.jsx`, `multiTrackCapture.js`. Browser automation exercised joining, approval, consent, persisted indicator, reconnect, host End and ZIP. Separate controls show S01 backlog, clock and Batch state. | Chrome fake microphone on localhost. Cross-browser/mobile permissions, independent listening and real TURN traversal still require a pilot. |
| 10. Validation | BLOCKED | Node/React, Python, Chrome/CDP, real S01/S02 inference on prerecorded technical inputs, gap reconstruction, archive audit and frontend build. | Physical Levels 1–4, cross-network sync, one-hour wall-clock recording and WER/CER remain open. |
| 11. Release | BLOCKED | Separate worktree, primary flag, isolated evidence, documented contracts, startup and hands-on checklist in `MULTITRACK_PRIMARY.md`. | No release authorization or physical acceptance. There are pre-existing local changes in the checkout. |

The subsequent storage implementation and its separate acceptance evidence are recorded in [STORAGE_PHASE2_ACCEPTANCE.md](STORAGE_PHASE2_ACCEPTANCE.md).

## Measurements

| Workload | Result |
|---|---|
| Two Chrome renderers, 48 kHz fake media, real S01, reconnect | 185 timestamped revision observations. End-of-source to journal observation p50 112 ms, p95 3813 ms, max 6613 ms. Estimated clock uncertainty 8.4 and 13.7 ms. Two complete WAVs and one incomplete epoch. |
| Six Chrome renderers, 48 kHz fake media, real S01, reconnect | 294 observations. p50 22.79 s, p95 29.58 s, max 31.20 s. Estimated clock uncertainty 12.0–68.7 ms. Six complete WAVs, one incomplete epoch, participant audio HTTP 403, host ZIP 146,746,409 bytes. Batch failure injected in this browser harness. |
| Two paced 16 kHz store inputs, 22 s each, shared S01 CPU worker | Sampled 9.34 native process CPU-seconds in 23.53 wall seconds, peak sampled Python working set 306,102,272 bytes at 250 ms intervals. Excludes Chrome, Socket.IO and the Node process. |
| Six fixture socket sources, S01 and S02 in the same meeting | One original lasting 42 s and five lasting 6 s each. S01 finalized every saved sample. Six distinct WAVs, 17 S02 segments; offline merge blocked on absent physical evidence. |
| Native recovery fixture | Two playable runs around the 1600-sample gap [96000,97600) at 16 kHz. S02 returned two segments. Neither crossed the gap. The epoch remained INCOMPLETE. ZIP audit opened all 275 references in 131 entries. |

The browser latency starts at the estimated meeting time of a hypothesis's last source sample and ends when the harness observes its journal entry. It includes loopback capture, transport, storage, queueing, model and polling. It excludes the device's unknown acoustic delay and a downstream ML application's own poll/UI delay. The two load levels used different backlog revisions and were separate runs. Values from these fixtures cannot establish recognition accuracy or a maximum supported microphone count.

## Evidence locations

Artifacts below are relative to this directory. Browser profiles, raw recordings, model outputs and ZIPs stay in the ignored private evidence tree.

- `private_evidence/browser-1795276300565/BROWSER_REPORT.json` — two renderers and S01.
- `private_evidence/browser-1795276030586/BROWSER_FAILURE.json` and `private_evidence/browser-1795291698266/BROWSER_FAILURE.json` — earlier six-renderer failures.
- `private_evidence/browser-1795291825375/BROWSER_REPORT.json` — six renderers with S01, reconnect and ML.
- `private_evidence/browser-1795292391269/BROWSER_REPORT.json` — production mode handler with fixture meeting storage and conflicting client query.
- `private_evidence/native_socket_smoke-1795292158878/NATIVE_SMOKE_SUMMARY.json` and `download.zip` — combined native pipeline run.
- `%TEMP%/mia-export-review-cHAT8V` — final per-track archive inspection using a disposable copy of the combined native fixture.
- `%TEMP%/mia-s01-smoke-T4RlU2/paced-resources.json` and `%TEMP%/mia-recovered-batch-YmxraU` — resource sampling and native gap fixture.

## Reproduction

From the integration checkout, set the Python environment, model directory and PYTHONPATH in `REPRODUCTION.md`. Set `MIA_VAD_ASR_SOURCE_ROOT=C:\file\VAD_ASR_Diarization` for the coordinator integration suites. Browser/native runners use fresh evidence locations and existing local fixture inputs.

```powershell
node --test --test-concurrency=1 apps/backend/tests/*.test.mjs apps/frontend/tests/*.test.mjs
py -m pytest -q -o addopts='' experiments/participant_tracks_phase3_1/test_primary.py experiments/participant_tracks_phase3_1/test_bounded.py experiments/participant_tracks_phase3_1/test_zip_audit.py experiments/participant_tracks_phase3/test_exports.py packages/audio/tests/test_wav_transcription.py packages/contracts/tests/test_transcript.py tests/integration/test_live_audio_transport.py tests/integration/test_phase3_application_audio.py tests/integration/test_phase4_reliability.py
$env:MULTITRACK_PRIMARY_ENABLED='true'
node experiments/participant_tracks_phase3_1/browser_smoke.mjs 2
node experiments/participant_tracks_phase3_1/browser_smoke.mjs 6
node experiments/participant_tracks_phase3_1/run_native_smoke.mjs
node experiments/participant_tracks_phase3_1/recovery_smoke.mjs
py -X utf8 experiments/participant_tracks_phase3_1/measure_stream.py 2 220
```

The full Node run passed 145 tests in serial execution. Under heavy parallel load the pre-existing task-trash test sometimes missed its 60 ms fixture undo window. The Python set passed 133 tests with the external coordinator source enabled. An earlier checkout of the new code hit a Windows long-path error in Batch staging; the native rerun above used extended paths. The very short initial S01 cold-start fixture produced no live observations before its input ended. Neither that run nor a final-only drain was used to measure live browser latency.
