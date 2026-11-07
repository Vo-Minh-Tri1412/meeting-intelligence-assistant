# E2 — actual VAD→ASR/public-result boundary
Run `20261106T122751Z`. Artifacts: `C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z`. No production source/model/contract/default changes. No stage/commit/push/merge.

Decision: **PASS WITH LIMITATIONS**. Existing causal VADStreamingSession multi-band pipeline → StreamingAudioHandoffBuffer (80ms pre/post-roll) → DualTrackASRCoordinator (S01 chunk32 native stream, S02 INT8 offline) → CompletedSegmentBridge → unchanged FSM → actual app room delivery → in-process validated TranscriptSegment recipient. Test-only app flag enabled; production defaults unchanged. Non-causal VAD algorithms preserved, not exercised here.

Data gate was written before inference (`data_gates.json`). There are 23 variants, not 23 independent recordings. Five exact zeros; four D1 candidates; five controlled gain reductions; five original EOF cases; four .7s-prefix controls. D2 MATCH establishes reviewer-reported parent speech, not independently certified labels. No fabricated recordings or speaker annotations; no broad benchmark.

| Case | Category | VAD segments | S02 calls | Public payloads | Final units |
|---|---|---:|---:|---:|---:|
| E2_00_digital_zero | digital_zero | 0 | 0 | 0 | 0 |
| E2_01_digital_zero | digital_zero | 0 | 0 | 0 | 0 |
| E2_02_digital_zero | digital_zero | 0 | 0 | 0 | 0 |
| E2_03_digital_zero | digital_zero | 0 | 0 | 0 | 0 |
| E2_04_digital_zero | digital_zero | 0 | 0 | 0 | 0 |
| E2_05_noise_candidate | noise_candidate | 0 | 0 | 0 | 0 |
| E2_06_noise_candidate | noise_candidate | 1 | 1 | 2 | 1 |
| E2_07_noise_candidate | noise_candidate | 1 | 1 | 2 | 1 |
| E2_08_noise_candidate | noise_candidate | 0 | 0 | 0 | 0 |
| E2_09_gain_derived_speech | gain_derived_speech | 1 | 1 | 2 | 1 |
| E2_10_gain_derived_speech | gain_derived_speech | 1 | 1 | 2 | 1 |
| E2_11_gain_derived_speech | gain_derived_speech | 1 | 1 | 2 | 1 |
| E2_12_gain_derived_speech | gain_derived_speech | 1 | 1 | 2 | 1 |
| E2_13_gain_derived_speech | gain_derived_speech | 1 | 1 | 2 | 1 |
| E2_14_source_eof | source_eof | 1 | 1 | 2 | 1 |
| E2_15_source_eof | source_eof | 1 | 1 | 2 | 1 |
| E2_16_source_eof | source_eof | 1 | 1 | 2 | 1 |
| E2_17_source_eof | source_eof | 1 | 1 | 2 | 1 |
| E2_18_source_eof | source_eof | 1 | 1 | 2 | 1 |
| E2_19_ordinary_control | ordinary_control | 1 | 1 | 2 | 1 |
| E2_20_ordinary_control | ordinary_control | 1 | 1 | 2 | 1 |
| E2_21_ordinary_control | ordinary_control | 1 | 1 | 2 | 1 |
| E2_22_ordinary_control | ordinary_control | 1 | 1 | 2 | 1 |

Five zeros have accepted intervals [], S02 0, public 0. S01 continuous accept is separate from VAD-gated S02/public publication. All 16 observed crops exactly match submitted source samples; offsets/crops/VAD spans/raw results are in `traces/E2*.json`. Rejected intervals are the complement of accepted intervals, not independently labeled silence.

All 14 reviewer-MATCH variants emit nonempty final text. Exact normalized equality: 11/14; first+last token equality: 14/14. Three variants of one source render `lĩnh` as `lịnh`; origin may be recognition/context/reference convention, not a confirmed integration truncation defect. Detailed original/produced text: `speech_preservation.json`. No 120ms interpolation; S02 words remain None and full text survives.

`noise_review_reconciliation.json` explicitly separates two reviewer noise-only reports, one UNCERTAIN and one possible-speech free-text report. Both reviewer noise-only inputs emit no public text. OTHER free text is never promoted to a trusted transcript; the UNCERTAIN case emitting text is not automatically a proven hallucination. Initial candidate classification remains in immutable execution traces; later evidence reconciliation does not rewrite D2 verdicts.

EOF finalization and crop equality verify lifecycle/data integrity, not labeled consonant preservation. Need natural low-volume speech and human onset/offset references for stronger acceptance. No gate/threshold/model change was justified by these runs.
