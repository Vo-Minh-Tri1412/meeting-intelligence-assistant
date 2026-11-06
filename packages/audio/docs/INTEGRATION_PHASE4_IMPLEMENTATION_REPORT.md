# Phase 4 — Long-Meeting Reliability, Finalization & Speaker Evidence

2026-11-06, resumed after the usage checkpoint. **Internal conditional implementation: PASS WITH LIMITATIONS. Production/default rollout: NEEDS REMEDIATION.** The existing application default remains disabled. The new ownership/finalization mode and experimental speaker policy are both explicit internal opt-ins; legacy application tests retain their previous semantics.

## Scope, repository and evidence boundary

Root `C:/file/meeting-intelligence-assistant`; branch `feat/audio-vad-pipeline`; HEAD `6b93a1a76a9950777e01f215559cd97620274e00`; MERGE_HEAD `e1b7fb170463a6df8b8a10be6f83b1331dbe5199`. The prior unfinished merge, staged changes and unrelated dirty/untracked work remain. No stage/commit/push/reset/clean was performed.

Read the Phase 3 implementation/release gate, retained test/diff evidence, actual coordinator promotion/refinement lifecycle, binding/bridge/FSM, diarizer registry semantics and existing tests. Phase 3's 477-test result was historical; fresh regressions are logged separately. The external VAD/ASR source and data were read/imported, not edited; imports/tests may update caches. No models were downloaded or trained and no dependency was added.

Usage interruption lost the in-memory tool log/hash snapshot and old process handles, but source edits survived. The four pre-Phase-4 file texts were reconstructed strictly in memory from retained Phase 2/3 unified diffs and the unchanged index, with hunk/context assertions. Phase-only diff uses these reconstructed texts, not HEAD (which would mix the unfinished merge and older phases). A new 97-file hash snapshot was taken at resume; it is explicitly a resume snapshot, not retroactive proof of every pre-interruption file. Fresh terminal logs/measurements are retained; inaccessible old benchmark output is not fabricated or treated as the final result.

## Exact implementation inventory

Paths are under `C:/file/meeting-intelligence-assistant/`.

| File | Change and necessity |
| --- | --- |
| `packages/audio/src/meeting_audio/application/_coordinator_binding.py` | Opt-in producer lifecycle closure/retirement, EOF and async-resync preflush checkpoints, bounded source/handoff admission, explicit diarizer replacement-epoch recovery and original input export. |
| `packages/audio/src/meeting_audio/application/_observation_reliability.py` | Private transactional per-content finalization/retirement, bounded closed speaker support and experimental temporal-support confirmation. |
| `packages/audio/src/meeting_audio/application/reconciliation_fsm.py` | Private per-content finalization hook; FSM still owns every segment ID, sequence, revision and final snapshot. |
| `apps/api/src/meeting_api/_audio_integration.py` | Compatible private opt-in arguments plus explicit close/ACK-before-release of room attachments and bounded identity tombstones. |
| `packages/audio/src/meeting_audio/application/_producer_retention.py` | NEW private compatibility/ownership adapter for closure evidence and safe retirement of delivered producer records/logs/handoff crop references. |
| `tests/integration/test_phase4_reliability.py` | NEW connected lifecycle, >256-unit, refinement, recovery, pressure, release and transition-fault tests. |
| `packages/audio/tests/unit/test_phase4_speaker_policy.py` | NEW comparative threshold-3, duplicates, overlap, A/B/A, unknown, epoch and adverse recognition tests. |
| `tests/integration/test_phase4_evaluation.py` | NEW synthetic validation of metric/trace plumbing; no real-model result. |
| `scripts/measure_phase4_runtime.py` | NEW repeatable concurrent long-application workload, RSS/CPU/GC/throughput and default/experimental speaker comparison. |
| `scripts/evaluate_phase4_results.py` | NEW offline scorer for existing labeled runtime JSONL traces; no inference or model download. |

Required evidence: implementation report, test matrix, raw test logs, phase-only Git diff, PERFORMANCE.json, release gate. Supporting JUnit output records focused and final full-suite results. Prior phase reports/source/tests are not rewritten as new work.

## A. Finalization contract based on actual producer lifecycle

The coordinator's `UtteranceRecord.is_final` and `TranscriptEvent.is_final` do **not** prove public revision closure. Its public `promote_refinement` accepts a COMPLETED nonempty S06B candidate against the current S02 revision, with no deadline or close-revision acknowledgement. Merely waiting for a refinement job to finish therefore cannot justify public finalization. A test runs the real refinement scheduler/promotion method and verifies same-ID correction before public finalization; identical promotion remains idempotent.

New `producer_lifecycle=True` mode applies the following explicit ownership contract:

1. Binding exclusively owns producer feed/scheduling/reset/resync/close; external resubmission, direct mutable-record edits or injected later S02 events are outside this closed-source contract.
2. Early closure requires **no configured refinement scheduler**, completed offline state, an event/projected result matching the retained S02 result, and matching effective S02 text/revision. Empty completed results are handled without inventing a public segment.
3. Accept full text as tentative using the existing bridge; serialize a same-ID, higher-revision public final snapshot through the FSM's private method. Do not split/retract/replace finalized output.
4. Delivery ACK precedes retirement. Serialization/delivery failures retain the crop/observation/outbox and retry the same public ID/revisions.
5. A source finalized under this contract rejects unsupported higher revisions explicitly. Retired sources reject stale replay rather than being silently recreated. Recent exact duplicates remain no-ops.

For refinement-enabled producers, source closure remains **BLOCKED**. Such content stays tentative and retained; strict EOF, reset, close and resync cannot force it final while later legal promotion remains possible. This is an isolated missing producer lifecycle contract, not inferred from elapsed time. The old `producer_lifecycle=False` mode is retained for compatibility; its EOF-based behavior and 257-active-unit limitation are not claimed globally fixed.

```mermaid
flowchart LR
  A[Completed ASR result] --> B[Tentative public segment]
  B --> C{Producer revision closure proven?}
  C -->|No: refinement can still be promoted| D[Retain content/audio and revision eligibility]
  D -->|Legal promotion: same ID, next revision| B
  C -->|Yes: no refinement and matching effective S02| E[FSM public final: next revision]
  E --> F[Delivery acknowledgement]
  F --> G[Retained closed window]
  G --> H[Retire source/history with watermarks]
```

## B. Ownership and long-meeting retirement

`producer_lifecycle=True` is selected explicitly at the existing private application attachment. Default `history_limit=256`, `retained_closed=32`; retention must be smaller than history capacity. These are resource settings, not time-based revision deadlines.

After acknowledged public-final output, the compatibility adapter retires a monotonic eligible prefix, retaining recent closed records. It releases finalized FSM content/history, processed producer events and utterance records, plus obsolete handoff emitted-crop references. It preserves active/queued records and the handoff's latest crop/independent segment counter for EOF metadata. Source/epoch retirement watermarks reject replay after history is released. Closed speaker support is separately bounded by history capacity and contains labels/intervals, not audio.

The adapter uses private producer storage under the producer lock, checks expected container shapes, and never edits the external checkout. This is version-sensitive **exclusive integration ownership**, not an unconditional public library guarantee: queries for retired utterances no longer return their old data in this opt-in mode. Other code must not depend on unlimited append-only producer history while transferring that ownership. Old compatibility mode does not prune those structures.

Pending queues/outbox remain bounded and backpressure is explicit. Failed or revision-eligible records are not deleted to meet memory budgets. Strict admission also accounts for retained producer crop bytes, active handoff buffer bytes and event count before accepting another input chunk. A continuously active utterance cannot simply bypass checks because it has not emitted a crop. Admission may exceed a threshold during one already accepted chunk; the next feed is rejected while retaining data. These budgets do not bound opaque model/backend allocations or prove durable recovery.

Explicit `release_completed_audio(app, room_id)` closes and acknowledges output before dropping the heavy attachment. Failure leaves the binding attached. It records a compact retired-room identity so a same-room session is not accidentally recreated with reused segment IDs; tombstone budget is 1,024 and exhaustion is explicit. The helper is internal and does not automatically remove existing compatibility sessions on close. Caller-held producer/model references remain caller-owned. Tests verify successful release allows the binding to be garbage-collected and that failed release retains pending data.

### Connected long workload

The dedicated test processes **1,024 sequential VAD utterances** through actual coordinator/VAD/projector, private app attachment, FSM, serializer and room delivery. It uses history 8 / retained closed 2 to exercise frequent cleanup: <=3 producer records, <=2 content/history entries, preserved text, 1,024 unique monotonic segment sequences, final revision 2, no pending crop/outbox after successful delivery. Audio, ASR and speaker evidence are deterministic fixtures; this is structural reliability, not a dataset-accuracy claim.

The separate measurement uses the default history 256 / closed retention 32 and two concurrent application sessions, 600 units/session: **30 simulated minutes/session**, 1,200 finalized units. Both complete past 256 without force-finalization. Each retains <=33 producer records, <=32 contents, <=163 producer events and 2,908,160 crop bytes at sampled post-ACK boundaries. Two explicit releases leave zero attachments and two compact tombstones. This is not evidence for refinement-enabled long meetings or arbitrary failure-free cleanup across every producer version.

## C. Experimental speaker evidence at threshold 3

`experimental_speakers=False` remains the default. No diarization algorithm, embedding model, threshold, confidence value or word-timestamp provenance is changed.

Experimental confirmation separates three concepts: upstream recognition labels/confidence, non-overlapping temporal crop support, and public stability. It considers prior **closed** content evidence plus the current recognition, one support per content unit. It requires disjoint full acquired crops; different source/content IDs alone cannot create independence. Tentative revisions and same-crop retries add no closed-support vote. Unknown/overlap or an observed label change breaks confirmation. Threshold stays 3. Only homogeneous full-content speaker evidence can use this cross-content path; ambiguous/multi-run content stays unknown. Existing trusted-alignment A/B/A behavior remains covered in legacy/Phase 2 tests; the new policy does not manufacture word alignment.

Closed supports cannot later be legally revised under the strict producer-closure contract. Public speaker IDs in the experiment are namespaced by epoch (`e0:...`, `e1:...`), preventing a reset registry label from asserting cross-epoch person identity. Earlier finalized unknown units are not retroactively relabeled. A/B/A over distinct units needs three new disjoint supports after each observed change; short/unknown/overlap remains representable.

Comparative fixture: default 0/32 confirmed versus experimental 30/32. Actual PyannoteDiarizer/registry logic with synthetic fixed embeddings over 600 units/session gives default **0/600** versus experimental **598/600**, both at threshold 3. The homogeneous oracle fixture reports zero wrong named units; this is not real-model accuracy. An explicit adverse fixture has **5 wrong public labels in 8 units** when the recognition label stays A while the true person changes to B. Temporal separation cannot fix systematic recognition error or prove statistical acoustic independence. Therefore higher confirmation count does not authorize activation; real labeled evaluation and a policy decision remain required.

## D. Poisoned inference recovery

There is no model rollback. New `recover_diarizer(recovery_id)` is an explicit idempotent operation, allowed only in strict no-refinement mode with a poisoned diarizer, retained queued crop, no uncertain producer task/error and no old tentative content. It delivers any old outbox, closes valid old output, increments epoch and maps queued identities by preserving session/source/content/ordinal/revision while replacing only epoch. `_last_recovery` records the stable operation ID and old/new epochs; retry with that ID does not increment epoch or feed producer audio again. The bridge resets the existing diarizer registry on acquisition in the new epoch. A second failure remains a new explicit recovery decision.

For uncertain producer mutation, original input is kept as a separate read-only acquisition, along with `(session, epoch, original first sample, length)`; the worker receives its own copy. `recovery_snapshot()` exports input, pending observations, outbox, failure and replacement metadata for manual recovery. It never blindly replays audio after uncertain source state. Refinement/partial-tentative cases outside the safe mapping remain gated. Nothing persists across process death; restart needs a fresh session identity or a separately approved persistence/checkpoint contract.

## E. Flush/retry transitions

Producer EOF flush now has a checkpoint (`producer` -> `downstream`): serializer/send failures retry downstream and do not run producer flush again. Cancellation awaits the same shielded worker. Reset/resync clears that checkpoint only when a new epoch commits. Async resync's preliminary flush also has a stable index/stage, so a failed preflush delivery is not rerun on retry. The producer's own resync may still call an already-empty flush internally; tests distinguish this safe existing no-op from retranscribing the crop. Strict refinement-enabled resync is rejected before mutating producer state.

Fault tests cover EOF send failure, finalization serialization failure, cancelled producer flush, async preflush failure, source failure, retained original audio, old pending output, registry reset and repeated recovery IDs. Existing Phase 3 recipient ACK tracking is preserved: one successful recipient is not resent a payload merely because another recipient fails. A remote send that mutates then throws/cancels still has an uncertain outcome; no network/process exactly-once guarantee is claimed.

## F. Evaluation preparation and limitations

`scripts/evaluate_phase4_results.py --results TRACE.jsonl [--output METRICS.json]` scores existing traces; it does not load or change a model. Each JSONL row explicitly identifies `sample_id`, `sample_rate` (8/16 kHz), execution provenance, hypothesis text, optional reference text/turns, hypothesis turns, same-clock monotonic onset/partial/final timestamps, resource samples and recovery events. Missing data returns null / NOT VERIFIED, not zero errors or fabricated latency.

Text scoring declares NFC/lowercase/whitespace-collapse normalization, punctuation retained, CER including normalized spaces; production transcript text is unchanged. DER reuses the existing project scorer with named-label mapping, zero collar and overlap scoring; unknown labels never map to a real speaker. Named confusion is measured after label mapping, not certified real-person recognition. More than 8 speaker labels is explicitly gated because the existing mapping enumerates permutations. The protocol is documented rather than claimed bit-equivalent to every NIST/dscore configuration; see the primary [dscore metric documentation](https://github.com/nryant/dscore). Synthetic tests validate WER/CER, unknown handling, overlap/missed time, trace clocks, sample rates and missing-label behavior.

Availability check in the actual MIA virtual environment found `sherpa_onnx`, `faster_whisper`, `pyannote` absent. The external model tree contains 37 ONNX paths; their complete runtime readiness/hashes were not certified. The test manifest has 62 text references but all 62 lack speaker_id; diarization annotation/identity ground truth is not established. No dependency/model download is authorized by this phase. **Real model WER/CER/DER, actual unknown/false attribution rates, first-partial/final model latency and GPU use remain NOT VERIFIED.** Existing artifacts were not falsely described as unavailable.

## Performance evidence and remaining gate

PERFORMANCE.json retains two measurements. Initial RSS rose from 155,885,568 to 251,990,016 bytes despite bounded pipeline counters. Investigation found the test FakeASRBackend audit kept every ASRRequest/crop. The workload's bounded fake now retains one request (and one mock streaming session); this changes fixture logging, not real inference. The rerun keeps that counter <=1, with RSS 143,294,464 at 100 units/session and 143,810,560 at 600 (about 0.49 MiB growth).

Rerun: 63.31 s wall, 63.02 s process CPU, 18.95 finalized units/s, bulk feed p50 94.63 ms / p95 135.05 ms / max 211.88 ms, maximum explicit GC pause 34.13 ms. The declared structural target is p95 <=250 ms and <=33 retained producer records/session; it passed this workload. Bulk feed includes actual app/coordinator/VAD, candidate-state deepcopy, serialization and fixture delivery. This is neither onset latency nor real-model/network performance. Isolated final-source deepcopy timing is not separately measured; bounded state reduces its input size but copying remains part of runtime cost. The measurement preceded the last active-handoff/event admission guard; final regression validates that guard, and no production SLA is inferred from checkpoint timings.

Refinement-enabled closure/cleanup, opaque model retention, arbitrary out-of-order capacity, durable restart, real speaker accuracy and network audio ingress remain release gates. No active content/audio/output is silently evicted to hide those limits. The largest safe compatible phase is delivered; production rollout and changing default policy remain separate decisions.

Fresh final validation: **509 repository tests passed**, including all **32 Phase 4 cases** on the final source. The earlier dedicated focused run passed 31 cases; after the last active-handoff guard, its targeted case passed separately and the final 509-case full run validates all 32 together. The final full-suite XML is the authoritative matrix source; RESULTS.xml is its 32-case Phase 4 subset, not a separately claimed execution. Audio-package run: **432 passed**. Combined CP1 + Phase 2 + Phase 3 run: **156 passed** (56 + 59 + 41). External ASR adapter architecture: **14 passed**. Changed-file Ruff and git diff --check passed. Counts overlap and must not be summed as independent cases. No tests were skipped in the final opted-in repository run.

Stop after Phase 4 reporting. No commit/push or default activation.
