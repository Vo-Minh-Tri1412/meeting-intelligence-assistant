# S01 microphone incident on main

## Reproduction

Main `54340c3` shares its S01 implementation with `b12df2b`, the source running on the local server when the recording was made. The initial 319 committed chunks of epoch 0 were contiguous and passed individual SHA-256 verification. They contain 1,531,200 mono float32 samples at 48 kHz. The float WAV regenerated from this prefix decodes back to the same bytes. It has peak 0.64419 and RMS 0.03513. Of nonoverlapping 20 ms windows, 11.72% are below −50 dBFS and 0.063% are below −60 dBFS. These amplitude statistics describe the signal level.

The frontend reported mono input with echo cancellation, noise suppression and automatic gain enabled. The capture metadata intentionally omits the browser device and group IDs. It cannot identify the selected hardware. The recording, transcript text and playback files are private local evidence.

## VAD and decoder

The segmented source reader resolves each sequence to a file extent and verifies SHA-256. S01 verifies the bytes again, downmixes to mono and applies the 48 → 16 kHz FIR resampler. At the end of chunk 319 the FIR retains 33 source samples of right-hand support. The VAD and decoder cursor are both at 510,389 samples at 16 kHz. EOF advances the cursor to 510,400.

Five initial warm-up frames were followed by early speech bootstrap at frame 5. This set the two lowest band noise floors to `1e-5`. The floors stayed there for 6,372 frames and the VAD emitted 6,367 SPEECH-state frames. The active segment began at 25 ms, so the conservative finalized watermark stayed at 0. The decoder had an active session and received the resampled audio. It returned no text. EOF produced one full-length VAD crop and an empty S01 FINAL. The existing Batch S02 implementation read the same prefix using its PCM16 working copy and bounded crop splitter. It produced two nonempty rows across the full recording, with 3 and 12 characters. This is recognition evidence and does not establish intelligibility or accuracy.

## Change and verification

New `LOCAL_MIC_ONLY` S01 epochs persist `s01_ambient_warmup`. Their noise estimator excludes digital zeros and measures the existing 40-frame acoustic warm-up before scoring. The existing fast bootstrap, thresholds and segmentation stay in effect for historical epochs, other inputs and S02. A gap restarts the per-run VAD using the same persisted policy. This preserves historical revision replay and avoids modifying stored capture bytes. Speech starting in the initial 200 ms of usable input can be underrepresented in the warm-up path. Multi-device and varied-background testing are still open.

On the original 319 chunks, the new path had 12 finalized crops before EOF, 4 nonempty PARTIAL revisions and 2 nonempty FINAL rows. The watermark advanced to 1,512,000 before EOF and 1,531,200 after it. A separate physical microphone capture of 257 chunks and 1,230,208 source samples was recommitted byte-for-byte to an isolated store. The new production worker and SQLite journal recorded 9 nonempty PARTIAL revisions and 4 nonempty FINAL rows before EOF. The watermark reached 1,220,577 before EOF and 1,230,208 after it. These are replays of real captured PCM. Live browser acceptance on the patched host is still open.

To capture source-safe worker state, start the local backend with `MULTITRACK_S01_DIAGNOSTICS=true`. The backend records one structured sample per ten chunks, plus gap and EOF calls. It records the VAD state and frame count, per-band floor and freeze counts, candidate/active/pending source positions, crop count, source and decoder cursors, and empty/nonempty output counts. The diagnostic record contains no PCM or recognized text. A diagnostic entry after a source gap refers to the new run. Its row counts may include rows from closing the previous run.

## Capture backpressure

AudioWorklet grants 16 in-flight credits and buffers up to 64 more chunks. The browser replenishes a credit after the corresponding durable ACK. It retries timeouts with the original sequence, source bounds and bytes. The per-track server writer serializes writes, syncs PCM, commits the index, then acknowledges. The previous implementation queued ACK retries as separate jobs even while the original write was still pending. Holding the writer and filling its 16 slots reproduces the rejection of a valid retry.

Identical retries now share the original commit promise. Conflicting payloads and a seventeenth distinct pending chunk still fail. The test verifies that a retry cannot report success before the commit and that it does not increase stored bytes. The original incident lacks enough timing evidence to attribute its queue saturation to retries, disk I/O or competing workloads. The existing overrun and incomplete-track behavior remains in effect.

`MULTITRACK_CAPTURE_DIAGNOSTICS=true` records one in ten successful ACKs, all ACKs taking at least 500 ms, queued retries and full-queue events. Trace fields include queue depth, queue time, validation and hash time, PCM write and sync time, and index commit time. The browser also reports optional ACK round-trip time through the existing QA telemetry channel.

## Isolated browser recording

One real microphone recorded 57.81 s in 579 ordered chunks at 48 kHz on the patched host. All chunks verified and the PCM in the authenticated playback WAV had the same SHA-256 as the committed source. The S01 journal had two nonempty FINAL rows before EOF. The longest VAD crop was 1.33 s and no PARTIAL was observed during this recording. S02 completed with three segments. Twenty-one S01 rows from the room's transcript endpoint matched their exact journal revisions. The sampled queue depth peaked at one. Across 58 sampled ACKs, durable p50 was 2.74 ms, p95 was 4.53 ms and max was 8.39 ms. The p95 PCM write/sync and index commit were 2.25 ms and 1.54 ms. No retry or full-queue event occurred. This measures a single active mic in isolation and does not qualify concurrent export or inference load.

The follow-up real browser recording committed 537 chunks and 2,577,152 samples (53.69 s). While the meeting was still OPEN, the journal already contained seven PARTIAL and five nonempty FINAL rows. At seal it contained nine PARTIAL and seven nonempty FINAL rows. A separate authenticated Chrome observer matched all seven current nonempty FINAL rows against the UI by track, segment, revision and text, and advanced playback time on the sealed S02 audio. The backend reported three S02 segments, and the WAV endpoint's PCM hash matched committed source bytes. The sampled durable ACK p95 was 4.42 ms, sampled peak queue depth was five, and no timeout retry or overflow was observed. This run did not use a reference transcript to qualify word accuracy or verify a particular capture device label.

## End Meeting after disconnect

The affected room was rejoined and finalized. The first epoch exceeded the capture writer queue and was marked disconnected before flush. Its committed samples were retained and Batch marked that epoch INCOMPLETE. The new epoch was COMPLETE. End Meeting is enabled for an operator who has joined the audio room, even without an active microphone or speaking grant.
