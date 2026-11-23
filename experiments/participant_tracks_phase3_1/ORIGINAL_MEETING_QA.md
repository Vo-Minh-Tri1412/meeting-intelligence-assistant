# Original Meeting UI and Multi-track ASR

The canonical `/meet/<meeting_id>` route resolves the meeting's persisted capture mode. New Multi-track meetings render the existing lobby, call controls, WebRTC tiles, chat and panel layout. The client attaches capture on the same authenticated Socket.IO connection after the canonical room join. `pilot:<meeting_id>` is an internal scope for capture status and flush notifications. Canonical participants send WebRTC offers, answers and ICE through the existing `meeting:*` handlers from PR #27.

The Legacy Live hook and the WebM meeting recorder are inactive in new Multi-track meetings. The backend rejects Legacy `audio:start` as soon as a Multi-track member joins the canonical call. Capture failure is visible in the transcript panel. Independent Upload Audio and the persisted Legacy meeting route remain available.

## Using the meeting

1. Sign in as a member. Guests who have a room ID and password use **Join by ID** in Workspace before connecting. Choose mic and camera settings in the existing lobby and select **Join meeting room**.
2. Open **Transcript**. Request a speaking grant and have the host or moderator approve it. Confirm consent and select **Authorize and start recording**. Call mute affects the WebRTC track. The separately authorized recording has its own PCM track and controls.
3. Select **Stop recording** to flush the current epoch. The completed speaking turn cannot be reused. After a disconnect, rejoin through the same meeting UUID and obtain a new grant for the next epoch. Existing epochs and missing ranges remain attached to the meeting.
4. Host selects **End Meeting** from the call controls. The backend flushes and seals active sources, then runs S02. The host's transcript panel stays available for individual transcripts, authorized playback and ZIP export. Merge remains blocked if clocks have insufficient validation.
5. The original **LLM assistant** shows the existing S01 Snapshot Consumer results. S01 output preserves track owner and clock provenance. A track owner is an account attribution. Host or moderator can expand **Advanced QA** for the exchange inspector, telemetry, watermark and synchronization evidence. This section starts collapsed.

## Automated browser coverage

From the integration worktree, use the model and venv configuration in `CUTOVER_QA.md` and run `native_room_qa.mjs` with two distinct speech WAVs. The harness exercises the original lobby and two Chrome processes, canonical media membership, both directions of audio/video track delivery, independent S01 and S02, playback, protected results and the absence of Legacy capture events. Loopback sessions and synthetic camera sources are fixtures. Physical and real-account gates have separate results.

Earlier diagnostic scripts that exercise the standalone QA layout can still be run against the checkpoint 1 commit `14cf812`. The original user route uses the embedded panel after this integration.

## Acceptance matrix

| Gate | Status | Observed evidence |
| --- | --- | --- |
| Original UI and mode | PASS | Two browser fixtures used the original lobby, shared call, participant tiles, transcript and assistant panel. Recording stayed active when the host muted their call microphone. Zero Legacy `audio:start` and `audio:frame` events were observed. |
| Shared room with real participants | BLOCKED | Fixture browsers shared one UUID and received audio/video in both directions. A guest authenticated against the isolated application database and reached the canonical room. A two-person session with physical devices is still pending. |
| PCM capture and durability | PASS | The isolated checkpoint 1 host accepted two physical captures without an observed overflow. The original layout fixture committed two independent WAV-injected tracks and passed separate PCM integrity checks. A prior browser run reported a 512-sample source gap as incomplete. |
| Live S01 | PASS | Actual worker and journal events appeared in the original browser transcript. The checkpoint 1 physical microphone also produced PARTIAL and FINAL before EOF. |
| S02 and playback | PASS | Two valid tracks processed individually after seal. Chrome advanced playback time for both authorized recordings and both endpoints returned HTTP 206 for a range request. Merge remained blocked with unvalidated clocks. |
| ML contracts | PASS | Scoped/final-only snapshot, revision, nullable-time, replay, retraction and fixture-receipt regressions passed. The existing assistant rendered `GEMINI_NOT_CONFIGURED`. |
| Real Gemini | BLOCKED | The isolated environment had no Gemini credential. |
| Recovery | PASS | The combined canonical signaling/capture reconnect test kept the original ACKed bytes, rejected access to the old epoch from the new socket and required a new grant before issuing the next track. It also rejected attempts to attach capture from a different meeting. |
| Security | PASS | Guest lacked transcript and Advanced QA access. Host QA was collapsed on first render. Legacy audio admission was rejected and source/data policy checks passed. |
| Physical microphone in the original layout | NOT_EXECUTED | The room was prepared for a repeat capture. The tester reported that their current environment was noisy and recording was unavailable. The separate two-physical-microphone gate is also NOT_EXECUTED. |
| CI | PASS | Foundation checks passed on the checkpoint 2 integration commit. The final acceptance checkpoint is verified by its own workflow on the same PR. |

The integration regression ran 209 backend/frontend Node tests. The final reconnect test passed separately and the browser harness was rerun with the mute and Advanced QA checks. Frontend build, language coverage, web contracts, shared JSON schema, repository layout and tracked-data checks passed. Checkpoint 1 ran 68 focused Python tests and retained the physical capture evidence in `S01_REAL_MIC_INCIDENT.md`. The delivery is stacked on PR #28, based on `main` with PR #27 already included. Neither the port 8000 process nor its capture storage was used for acceptance.
