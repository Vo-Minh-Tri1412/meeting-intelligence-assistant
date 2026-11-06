# Audio documentation

[Current WAV MVP runbook](RUNBOOK.md) ·
[Shared transcript contract](../../../docs/contracts/TRANSCRIPT.md) ·
[DVC workflow](../../../docs/data/DATA_MANAGEMENT.md)

The active flow normalizes uploaded or per-participant captured media to 16 kHz PCM WAV, runs multi-band VAD + streaming/offline Zipformer ASR (`S01` + `S02`), emits canonical `TranscriptSegment` records, and hands off finalized transcripts to Gemini synthesis via the web media worker (`meeting_api.media_job`), HTTP API, or CLI (`meeting-audio-demo`).

`api/` documents Python component interfaces, and `evaluation/` preserves pre-release ASR verification records. Metric runners live under `evaluation/asr/` at the repository root.
