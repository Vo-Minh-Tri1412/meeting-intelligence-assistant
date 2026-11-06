# Phase 4 release gate — 2026-11-06

**Conditional internal implementation: PASS WITH LIMITATIONS. Production/default rollout: NEEDS REMEDIATION.** Nothing in this report enables a new default route or grants a real-model accuracy claim.

| Gate | Status | Evidence / boundary |
| --- | --- | --- |
| No-refinement completed utterance -> monotonic public final -> ACK -> retirement | PASS | Actual connected app/VAD/coordinator/FSM tests; explicit producer ownership and effective S02 match. Same ID, revision 1 then final revision 2; no elapsed-time heuristic. |
| >256-unit connected application reliability | PASS WITH LIMITATIONS | Dedicated 1,024-unit actual VAD/coordinator test; two concurrent 600-unit sessions at history 256 complete. Applies to explicit `producer_lifecycle=True`, no-refinement ownership contract. Old mode remains compatible and retains old capacity limitations. |
| Bounded source history/audio and session attachments | PASS WITH LIMITATIONS | <=33 records / 32 contents / 163 events per measured session; ACK-before-prune, explicit failed/active/refinement backpressure and release/tombstone budget. Opaque model/backend allocation and all producer versions are not covered. |
| Refinement-enabled legal late revisions | BLOCKED | Existing coordinator permits later promotion of a completed candidate and has no revision-close acknowledgement. Keep tentative content; strict EOF/reset/close/resync cannot force finalization. Need explicit producer closure/approval contract before retiring these units. |
| Duplicate/overlap/revision/provenance invariants | PASS | Exact duplicate no-op or explicit retired-stale rejection; disjoint full-crop support required; no fabricated confidence/timestamps; no finalized revision/split/retract. |
| Speaker policy useful confirmation | PASS WITH LIMITATIONS, EXPERIMENTAL ONLY | At unchanged threshold 3, clean fixture default 0/32 vs experiment 30/32; measured sessions 0/600 vs 598/600. Unknown/overlap/revisions/epoch labels tested. |
| Speaker policy safety/activation | NEEDS REMEDIATION | Adverse synthetic recognition yields 5 wrong public labels in 8 units. Temporal support cannot correct systematic recognition error. Experimental flag stays false; real labels/false-attribution evaluation and separate activation decision required. |
| Poisoned diarizer with original queued crop | PASS WITH LIMITATIONS | Explicit stable recovery ID maps only epoch, resets existing registry and reuses crop without producer replay. Old output acknowledged; old tentative/refinement/uncertain producer cases remain manual gates. |
| Producer mutation / process crash | BLOCKED / NOT VERIFIED | Original read-only input and source origin exported; no blind replay or fake rollback. No durable checkpoint or cross-process exactly-once. Restart needs fresh session identity. |
| EOF/preflush/transition retry | PASS | Checkpoint producer vs downstream stages, same shielded operation after cancellation; retry does not reflush productive source or retranscribe crop. Existing internal empty resync/closed-producer flush is identified as a safe no-op. |
| Memory/performance | PASS WITH LIMITATIONS | Two-session workload final RSS about 143.3–143.8 MB over sampled 100–600 units/session, p95 bulk feed 135.05 ms; fixture request logging bounded separately. Not real-model/onset/network latency or a production memory bound. |
| Real-model evaluation harness preparation | PASS WITH LIMITATIONS | Reproducible JSONL scoring and numerical fixture tests, explicit missing-label/provenance/timing/resource statuses. Does not run or certify supplied model traces. |
| Real Vietnamese WER/CER, speaker DER/false attribution, first-partial/final model latency, GPU | NOT VERIFIED | Local ONNX paths exist, but required inference packages absent from current MIA environment. 62 text-labeled test rows all lack speaker_id; full diarization ground truth not established. No downloads/dependencies/model changes made. |
| Existing public API/algorithms/defaults | PASS | VAD/STFT, ASR/inference strategy, diarizer algorithms, TranscriptSegment v0.1 and public ports preserved. Private lifecycle/experimental flags are explicit; public transport/default route not changed. |

## Activation and next decision

The internal no-refinement path may be reviewed using `producer_lifecycle=True`, with configured retained-closed capacity below history capacity. Experimental speaker confirmation requires its separate flag and stays off. Private source pruning transfers exclusive ownership: external code cannot simultaneously require unlimited old producer queries or resubmit retired source IDs. Do not activate it implicitly on a shared coordinator.

The primary next decision is a **producer revision-closure acknowledgement** for refinement-enabled streams, including treatment of already computed but not yet approved candidates. Define when later promotion becomes explicitly illegal and when retained audio/history can be released. That resolves a demonstrated production blocker without inventing a deadline or force-finalizing v0.1 output. Speaker policy activation and actual model evaluation remain independent gates.

All test counts and exact IDs are in the final test matrix/logs. A passed synthetic memory/confirmation workload is not production readiness. Stop after Phase 4 reporting; no stage/commit/push/default activation.
