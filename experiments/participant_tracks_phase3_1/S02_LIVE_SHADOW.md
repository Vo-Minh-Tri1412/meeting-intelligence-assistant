# S02 live analysis and Shadow QA

New multi-track rooms with live ASR enabled use S02 for live analysis. The
room persists its source when capture is initialized. Its tracks use a 300 ms
merge gap and a strict 10 s model input limit, including padding. The
recognizer decodes each crop independently and publishes FINAL results to
the room's live journal. Internal analysis, recaps and the authenticated ML
snapshot read that journal. S02 snapshots support FINAL_ONLY.

When the host presses Analyze, the live worker requests a cut on each track
with committed PCM. It uses the latest queued chunk or the next chunk if
that extent is already being read. The worker records the cut sequence for
deterministic replay. The cut finalizes pending speech without ending the
track or resetting its VAD. Analyze waits up to 12 s for these cuts before
calling the analysis provider. The timeout reports that the audio is still
processing. Batch S02 after End Meeting continues to read the sealed original
tracks. Its scheduling check includes live S02 backlog.

Rooms with an existing capture state keep their original ASR source and
cursor namespace. S01 stays available for those sessions and its diagnostic
paths. S02 failures do not trigger an automatic switch to S01.

## Shadow QA for existing S01 rooms

The QA switch adds the `live_s02_shadow` transcript alongside the S01 transcript of an existing S01 room.

On an isolated Daily backend with transcript access enabled, set `MULTITRACK_S02_SOLO_PRIMARY=true` with Shadow and cap 10 enabled. A one-person Daily room with one microphone slot opens **Transcript S02** for its host. **Diagnostics → S01 · Đối chiếu** shows S01 FINAL. Analyze still reads S01.

For the isolated S02-only pilot, also set `MULTITRACK_S02_SOLO_ONLY=true` and create a fresh Daily room with one participant and one microphone slot. Set `LIVE_MEETING_INSIGHTS_ENABLED=true` for automatic recap and configure the existing analysis provider on the isolated backend. Leave `MULTITRACK_S01_PREWARM` off on that backend. The room saves its ASR mode on first connection. Its capture drives only the S02 worker. Both automatic recap and the internal Analyze snapshot consumer read its S02 FINALs. Existing rooms and external S01 snapshot consumers retain their original routing.

The solo mode holds neighboring VAD spans connected by pauses of at most 300 ms. It plans the fewest feasible crops, favoring more acoustic context when two partitions use the same number of crops. It bounds lookahead at 20 seconds, cuts sustained speech before EOF, and limits each model input to 10 seconds including padding. Inference runs independently for each crop. The merge policy is stored on each new track so replay uses the original crop rules.

## Run

Use a separate capture root, the primary multi-track meeting route, and a Python environment with the installed S02 INT8 bundle.

```powershell
$env:MULTITRACK_CAPTURE_ENABLED = 'true'
$env:MULTITRACK_MIC_CAPACITY = '2'
$env:MULTITRACK_S02_SHADOW_ENABLED = 'true'
$env:MULTITRACK_S02_SHADOW_MAX_SECONDS = '10'
node apps/backend/app.js
```

Set the usual backend settings plus `MULTITRACK_RUNTIME_VENV` and `MIA_ASR_MODELS_DIR` as in [CUTOVER_QA.md](CUTOVER_QA.md). Set `MULTITRACK_STORAGE_ROOT` to an isolated capture directory. Build the frontend before starting the backend when serving both from the same origin. Set the cap to `8` for the comparison. The policy is stored on each new track. Replaying a track after changing the environment retains its original cap. The downloadable source with the committed boundaries is the input for a paired quality comparison.

For local regression checks, run `node experiments/participant_tracks_phase3_1/native_room_qa.mjs $wavA $wavB` with the same flags. The harness uses two browser accounts and injected WAV microphones. It checks the standard call route and uses `?qa=1` for capture and playback evidence.

## Crops and recovery

Each contiguous run has one VAD ingest session. A fixed 20 ms feed grid makes the cut independent of transport chunking. The segmenter emits natural endpoints when the 80 ms post-roll is ready. When speech remains open at the configured cap, it compares 20 ms energy blocks in the last 500 ms and cuts at the end of the quietest block, breaking ties toward the cap. Forced boundaries have disjoint context on the two sides. The next crop continues at the same sample. EOF resolves the VAD tail. A verified discontinuity drains the old run and starts a new one at the original source position.

Retained waveform per track is bounded and checked at cap plus one second at 16 kHz. Model input has its own bounded copy while decoding. The worker keeps one recognizer with two CPU threads. It gets one committed source extent at a time. At most twice the configured mic capacity can hold in-memory processing cursors. Any excess track remains discoverable through its durable policy and PCM index. Dispatch is outside the durable PCM ACK, including when decoding or replay is slow.

The shadow SQLite journal commits FINAL and its source cursor in one transaction. Recovery replays the verified source, compares already committed text and crop bounds, and resumes past that checkpoint. A mismatch blocks publication and preserves the saved rows. An incomplete epoch retains its verified results and remains incomplete. Replay cost increases with the committed prefix and is part of the physical pilot assessment.

## QA delivery and measurement

The host opens **Diagnostics → S02 Live Shadow · Host QA** on the standard call route. The same panel is available in the `?qa=1` capture view. The host-only `GET /pilot/:id/s02-shadow` returns recent FINALs, source and ASR context ranges, split cause, queue and backlog telemetry, and clock eligibility. Queue depth counts ready track cursors. Queue wait comes from the time the triggering PCM extent became available to dispatch. The in-memory arrival and commit stamps are sampled within bounded history and can be null after restart. They are distinct from crop-ready, native inference and browser visibility. Subtract browser and server clock values directly only on the same clock or after verifying their offset.

`POST /pilot/:id/s02-shadow/snapshot` exercises the signed cursor and `FINAL_ONLY` contract as an authenticated host QA consumer. It uses a separate identity and keeps unvalidated audio in `unmapped_segments`. Reading this diagnostic snapshot does not trigger analysis. The standard ML snapshot endpoint reads the room's selected S01 or S02 journal and returns its namespace.

## Release evidence

### Default multi-track flow and manual Analyze

On 2026-11-27, a loopback replay used two authenticated capture clients with
separate tracks. Both used ordinary room admission. Each track committed all
400 PCM chunks, with matching audio hashes and no missing samples. The native
S02 worker made the live transcript with zero S01 calls. The host's Analyze
request emitted four on-demand crops across the two tracks and sent six
transcript segments to local Ollama. The request took 19.95 s end to end,
including 0.50 s waiting for S02 and 19.43 s for the local LLM. The test
used Qwen3 4B Instruct with a one-sentence summary prompt. Batch S02 completed
for both tracks after End Meeting. The merged timeline reported unvalidated
synchronization because the replay supplied no physical clock calibration.

A separate native benchmark decoded a fixed 10 s PCM crop five times after
model warm-up. Decode time was 397–449 ms, excluding capture, VAD, queueing
and the LLM. A six-track run with a local LLM on the same host encountered
capture ACK timeouts and exhausted the AudioWorklet queue. The capture
reports showed the affected tracks as incomplete. A six-track control used
native S02 and a fixture LLM response. It committed 2,400 chunks without
ACK timeouts, requested cuts on all six tracks and returned Analyze in
1.39 s, including 1.36 s waiting for S02. Three tracks had pending speech
and emitted on-demand crops. These runs used audio replay, not physical
microphones or a production deployment.

Run the accelerated S02-only lab from the repository root with the same native worker environment, a closed single-track 48 kHz float32 capture as source, and the local Ollama `qwen3:4b-instruct` model.

```powershell
$env:MULTITRACK_RUNTIME_VENV = 'C:/file/meeting-intelligence-assistant/.venv'
$env:MIA_ASR_MODELS_DIR = 'C:/file/VAD_ASR_Diarization/ASR_Benchmark/Models'
$room = Get-Content -Raw runtime/host/daily-solo-primary-room.json | ConvertFrom-Json
node experiments/participant_tracks_phase3_1/s02_solo_soak.mjs "runtime/multitrack/$($room.MeetId)" runtime/host/s02-only-local-125m 7500 20 8
node experiments/participant_tracks_phase3_1/s02_solo_soak.mjs "runtime/multitrack/$($room.MeetId)" runtime/host/s02-only-local-125m-packed 7500 40 4 1000 60
node experiments/participant_tracks_phase3_1/s02_solo_soak.mjs "runtime/multitrack/$($room.MeetId)" runtime/host/s02-only-local-125m-coverage 7500 40 3 1000 60 15000
node experiments/participant_tracks_phase3_1/s02_solo_soak.mjs "runtime/multitrack/$($room.MeetId)" runtime/host/s02-only-125m-pcm100-realtime 7500 1 16 100 0 2000
```

Use a fresh output directory for each run. The lab runs over loopback, exercises the browser capture controller and AudioWorklet code in a VM audio graph, takes real durable ACKs, and runs S02 and local recap inference. It uses scheduled recorded speech amid silence and advances the recap clock with committed source audio. The simulator paces input at the selected acceleration and caps its own in-flight chunks below the 16-credit browser window by default. It records waits for that cap. The run does not measure Daily media relay, physical microphones, wall-clock duration, or post-meeting Batch.

The first command uses normal 100 ms chunks. The second uses lab-only one-second chunks to reduce disk and IPC pressure. It pauses input when the sampled S02 backlog exceeds 60 source seconds. The third also extends the lab ACK deadline to 15 seconds to verify source coverage and recap after a slow ACK. It counts acknowledgments beyond the browser's normal two-second deadline. Report the three conditions separately.

The fourth command runs at the microphone's wall-clock pace. It uses the 100 ms worklet chunks, 16 credits, the normal 2 s deadline per attempt, and the worklet's normal buffer with no lab throttle. Recorded speech excerpts recur every two minutes with silence between excerpts. This is a solo load profile with real PCM, loopback signaling and a local provider.

`ack-trace.jsonl` records the source sequence, client ACK attempts and round trip, writer queue, validation, PCM file open and write, sync, SQLite commit, time to prepare the server reply, and periodic event loop delay. It contains no samples or recognized text. A retry of an in-flight sequence shares its durable write after the request's authorization and sample identity match. Each successful ACK still follows PCM fsync and index commit.

`result.json` is replaced atomically at checkpoints, on recaps and on completion. `insight.json` stores the latest recap and its inputs. The capture directory holds the PCM index and S02 journal. An interrupted run leaves its committed evidence available and requires a fresh run for a complete acceptance result.

| Gate | Scope |
|---|---|
| Bounded 8/10 s partition, no reset, packet invariance | Automated tests with a long open span and a short natural endpoint |
| Durable overload/recovery and cursor isolation | Automated committed PCM cursor and SQLite replay test |
| Physical two-microphone capture, overflow, reconnect and sustained latency | Requires two real participants and microphones |
| Word-WER and repetition/edge accuracy across A/B/C/D | Requires newly recorded, manually labeled PCM and a held-out split by meeting and speaker |
| Crop-ready to UI p95 ≤ 2 s | Measure in the physical run, including simultaneous long crops |
| Crop onset to valid ML input p95 ≤ 15 s | Requires validated source clock and confirmed compatible delivery |
| Crop onset to completed analysis p95 ≤ 30 s | Requires real ML inference |

For quality, use the identical verified PCM for production S01, S02 on the exact S01 crops, S02 with cap 8 and S02 with cap 10. Score pooled Word-WER and its substitution/deletion/insertion counts on the full assigned reference. Record empty outputs, genuine versus generated repetitions, and errors near natural and forced boundaries. Preserve capture excerpts and references outside Git. The config accepts 8 and 10 seconds for live QA. Use 12 seconds as a direct inference edge probe.

The local native committed-PCM smoke run fed the same 1,344,000 samples at 48 kHz to each of two tracks under each cap. Each policy finalized all source samples and returned 24 nonempty rows. Its source and context boundaries can be inspected in the shadow journal. Neither cap was exercised by a forced boundary on those WAV excerpts. The run establishes native PCM processing and sample accounting for those inputs. It provides no labeled WER or paced browser latency evidence.

In a loopback Chrome run, the shadow worker continued writing FINALs while the S01 subprocess reported a processing deadline. For shadow-enabled QA the harness records S01 progress separately, exports the shadow observation before End Meeting, and still checks Batch and playback when those steps complete. Production latency and coexistence under sustained real capture remain pilot gates.

On the integrated main base `b8c2df3`, the 10-second loopback run verified the host panel on the standard call route, no panel for the guest, and HTTP 403 on the guest's shadow request. Two WAV microphone tracks reached `COMPLETE`. The browser displayed three S02 Shadow rows across both tracks before End Meeting. S01 finalized both tracks separately, the shadow snapshot was `PARTIAL`, and Batch S02 and playback passed for both tracks. An earlier run reported a 1,536-sample gap near the start of one track and correctly blocked the whole-meeting Batch result. These runs provide local integration evidence. Physical capture continuity, sustained latency and labeled WER still need their own measurements.
