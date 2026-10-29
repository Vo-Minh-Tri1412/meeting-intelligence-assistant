# Audio package

Team 1 audio input, VAD segmentation, speaker attribution and ASR processing live here.
The initial [VAD-to-ASR audio handoff](docs/ASR_HANDOFF.md) implements source-waveform retention,
segment crop/padding and an adapter-neutral SpeechSegmentAudio boundary. ASR inference, resampling
and diarization remain future implementations.

See [shared decisions](../../docs/decisions/PROJECT.md), the
[transcript contract](../../docs/contracts/TRANSCRIPT.md) and
[development workflow](../../docs/development/WORKFLOW.md).
