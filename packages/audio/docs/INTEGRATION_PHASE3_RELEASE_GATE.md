# Phase 3 Release Gate — 2026-11-05

**Internal opt-in application integration: PASS WITH LIMITATIONS. Overall production/default rollout: NEEDS REMEDIATION.** No new default route has been enabled. Passing 477 deterministic repository tests is not a production-readiness claim.

| Gate | Status | Evidence / decision |
| --- | --- | --- |
| Existing producer -> application binding -> unchanged public transcript -> real WebSocket | PASS | 41 focused tests include real coordinator/VAD/projector, listener/log recovery and TestClient WebSocket schema validation. |
| Original text, missing/mixed alignment, one projection, provenance | PASS | Timed/untimed/mixed cases at 8/16 kHz; normalized projected times match producer output; default UNKNOWN provenance; no 120 ms converter. |
| Identity/replay/revision/overlap/conflict safety | PASS | Stable room/session, epoch, producer utterance/revision; identical replay no extra publication/vote; explicit stale/conflict/overlapping-content retention. |
| Recoverable serializer/delivery/cancellation lifecycle | PASS WITH LIMITATIONS | Same crop/task/identity and outbox payload retained; successful recipients not resent after another send fails; cancellation with uncertain remote/model side effects is not exactly-once. |
| Default activation and public API compatibility | PASS | Settings default false; no new default models, PCM route, changed public port/schema or dependencies. Existing health/signaling and audio regressions pass. |
| 8/16 kHz, EOF, resync/reset/shutdown | PASS WITH LIMITATIONS | Actual producer execution tested; explicit preflush before close, source epochs and retryable transitions. Failure shutdown retains memory only and can surface ExceptionGroup. |
| Long live meetings / unfinished transcript retention | NEEDS REMEDIATION | Actual default capacity probe blocks the 257th active content unit. Application needs a reviewed finalization/revision window and cleanup policy. Do not force-finalize or silently discard active content. |
| Actual producer log/utterance audio and app session retention | NEEDS REMEDIATION | Binding queue is bounded; producer log and retained crop/session lifetime are not whole-process bounded. Need owned cleanup/checkpoint semantics and workload measurements across long meetings/multiple sessions. |
| Useful confirmed speaker attribution at current policy | NEEDS REMEDIATION | Actual diarizer/registry with synthetic embeddings: 32 named raw units, 0 confirmed public units, threshold 3 unchanged. Registry observations overlap; confidence is not calibrated independence evidence. |
| New confirmation / trusted alignment / cross-epoch person identity policy | BLOCKED | Separate design approval required before changing confirmation semantics, lowering threshold, inventing provenance or equating reset registry labels across epochs. No such change made. |
| Poisoned diarizer/producer recovery with queued content | NEEDS REMEDIATION | Retained original input/crop and explicit failure; no generic model rollback. Binding cannot automatically rehome a failed observation into a new epoch without a reviewed recovery mapping. New-session/manual recovery required; no claim of seamless continuation. |
| Actual network audio ingress, browser transcript consumer / ACK semantics | BLOCKED | Current API is signaling only. This phase adds private opt-in attachment and additive transcript envelope, not an unapproved PCM wire protocol. Transport/auth/client contract needs review. Real WS delivery verified, UI rendering/remote ACK not verified. |
| Synthetic state processing target | PASS WITH LIMITATIONS | At 256 closed records, uninstrumented candidate p95 42.52 ms against a declared 50 ms structural target; max 57.40 ms. Tracemalloc p95 193.59 ms. Not a production SLA or model latency result. |
| Production WER/CER/DER, hallucination, speaker accuracy, onset/network/model latency | NOT VERIFIED | Real waveform/VAD used; acoustic models and test speaker outputs mocked in connected tests. Actual diarizer algorithm measured only with synthetic embeddings. |
| Durable restart / cross-process exactly-once | NOT VERIFIED | No database/broker/checkpoint introduced. New process must use a fresh session identity. Pending in-memory data can be lost on process death. |

## Internal milestones

- M1 PASS: real producer listener/query contracts and stable mapping implemented; pre-existing log adoption rejected without checkpoint.
- M2 PASS: opt-in API app attachment and actual delivery path implemented, default unchanged.
- M3 PASS WITH LIMITATIONS: recoverable failures tested; destructive/uncertain inference side effects require explicit recovery; no fake rollback.
- M4 PASS WITH LIMITATIONS: real turn/registry semantics inspected and measured; speaker/long-meeting policy is a release blocker rather than silently altered. Performance measurements have declared synthetic scopes.
- M5 PASS WITH LIMITATIONS: 41 new focused, 477 repository, 422 audio and 14 external contract tests pass; production measurements remain absent.

## Primary next decision

Review and approve a bounded **finalization/revision window plus pending-audio recovery contract**. It must specify when a completed utterance becomes publicly final, which later coordinator revisions remain legal under v0.1, how a poisoned observation is recovered under a new epoch/session, and when old source audio/history can be released. This addresses a demonstrated active-capacity gate; merely increasing history limits does not solve it.

Expected trade-off: earlier finalization reduces retention/copy cost but rejects later promotions/corrections; waiting longer preserves revision opportunities and adds memory/latency. No unsupported split/retract or public-schema migration may be assumed. Speaker policy, transport rollout and real-model evaluation follow their own approval/evidence gates.

STOP after this report. No commit/push; new route remains opt-in and disabled by default.
