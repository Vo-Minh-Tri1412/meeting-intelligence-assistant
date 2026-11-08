# Audio and ASR documentation

Owners: Nguyễn Minh Quân and Nguyễn Tấn Tài, Team 1.
Choose an ASR API, an existing model or a custom implementation behind the
[transcript contract](../../../docs/contracts/TRANSCRIPT.md).

Local docs should explain audio input, segmentation, speaker labels, partial/final text, corrections,
latency and failure handling. The contract fixes the output; it does not prescribe an ASR model.
Shared audio corpora and checkpoints use [root-level DVC](../../../docs/data/DATA_MANAGEMENT.md).
Real recordings never belong in Git.

## Module Documentation Index
- [VAD-to-ASR & Speaker Diarization Handoff](ASR_HANDOFF.md)
- [Layer 1 Streaming, Reconciliation & Speaker Diarization Implementation Report (Nguyễn Tấn Tài)](TAN_TAI_IMPLEMENTATION_REPORT.md)
