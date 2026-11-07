# Executed checks and evidence categories
Run `20261106T122751Z`. Artifacts: `C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z`. No production source/model/contract/default changes. No stage/commit/push/merge.

| Category | Actual result | Evidence / what it means |
|---|---|---|
| Synthetic harness helpers | 3 pass | gain/prefix source immutability and zero preservation; public revision/final/duplicate/time validation |
| Real-data preparation | 2 pass | pre-inference E3/E4 data gates; 24 actual input hashes and reviewer-reference provenance |
| Authentic component/contract tests | 95 pass, 0 fail/skip | RingBuffer, SlidingWindowSlicer, serializer, VAD bridge, FSM and TranscriptSegment tests; actual source with synthetic numerical/port fixtures |
| Existing connected regressions | 63 pass, 0 fail/skip | Phase 3 application + Phase 4 reliability/evaluation, real coordinator/VAD with fixture acoustic models |
| Real VAD/ASR/app path | 23 E2 executions | genuine S01/S02, actual spectral diarizer and completed-result binding, no mocked transcripts |
| Real standalone E3 batch | NOT RUN — data gate | No trusted multi-speaker reference; E2/E4 functional traces reused, no DER |
| Real engine E4 | 1 execution, 48.384s | real full engine components and typed app delivery; no 5–10min meeting/browser claim |
| Full authentic 5SP chain | NOT RUN — interface gate | Component suite passes; actual overlapping-window/native-ASR wiring not available/approved |

Automated pytest total **163 passed, 0 failed, 0 skipped**. E3/E4 meeting/E5 full-chain checks are explicitly NOT RUN/BLOCKED checks, not hidden pytest skips or test passes. 0 actual trace error entries. All sampled public payloads pass TranscriptSegment.model_validate and the independent lifecycle checker. No missing labels were fabricated.

Raw stdout/stderr and JUnit: harness_tests.*, e5_components.*, connected_regressions.*; real worker e2_probe_corrected.*, e2_full.*, e4.*, traces/*.json. e2_probe.stderr.log preserves the first environment failure before inference; corrected probe is included once among 23 E2 cases, not an additional sample. Reproduction commands are in REPRODUCE.md.

Initial Ruff found one import-group blank line and one unused reporting import; both corrected. The actual inference worker source is archived as executed_run_source.py. Final run.py differs only by that blank line, so no model rerun was justified for formatting. Reporting logic keeps stage failures independent. Full source identities are retained in execution_code_identity.json.
