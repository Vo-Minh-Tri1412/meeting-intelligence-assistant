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
