# Audio documentation

[Current WAV MVP runbook](RUNBOOK.md) ·
[Shared transcript contract](../../../docs/contracts/TRANSCRIPT.md) ·
[DVC workflow](../../../docs/data/DATA_MANAGEMENT.md)

The current flow is WAV → VAD → streaming/offline ASR → validated transcript →
optional Gemini analysis, available through HTTP, a local demo page and CLI.

`api/` describes Python component interfaces. `legacy/` and `evaluation/` preserve
the original author's reports and evidence limits. Current metric commands live
under `evaluation/asr/` at repository root.
