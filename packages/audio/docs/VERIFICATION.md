# WAV MVP verification — 2026-11-02

The normalized PR was checked in an isolated checkout, preserving unrelated annotation/mining work.

- Full Python suite with S01/S02 artifacts/runtime: **258 passed, 7 skipped**.
  Skips cover optional Torch, PhoWhisper/three-track weights and the unacquired Chunk16 model.
- Five lifecycle regression checks cover in-flight reset/resync, tail flushing, shared versus
  owned backends and cleanup after partial initialization failure.
- Artifact acquisition and verification checked the pinned source revisions and SHA-256 for
  S01, S02 and the upstream Vietnamese demo WAV. DVC pointers disable remote push.
- A real WAV passed through the HTTP endpoint, VAD, S01/S02, shared transcript validation
  and Gemini fast inference. A second run exercised upload and display through Playwright.
  CLI invocation also produced the validated transcript.
- The upstream sample is about 3.74 seconds long. It produced a finalized segment at
  275–3665 ms, revision 2, with unknown speaker preserved as null.
- Browser QA checked file upload, response rendering and the meeting-ID input pattern.
  The corrected page produced no console errors. Screenshots/results remain outside Git.
- Ruff, schema/type synchronization and the existing React production build passed.
- Audio and API wheels built successfully; archive inspection confirmed the ASR/VAD/STFT
  implementation and demo HTML are included.

This verifies the bounded WAV flow. It is not a new WER benchmark or validation on long,
multi-speaker meetings. The legacy reports retain their original evidence limits.
No ML training, automatic task/calendar changes or live browser microphone relay was run.
