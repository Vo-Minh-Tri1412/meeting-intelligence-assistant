# Integration Remediation Phase 2 — End-to-End Transcript Reliability

Checkpoint: 2026-11-05. **Verdict: PASS WITH LIMITATIONS for the internal completed-result integration, not a production rollout/readiness verdict.**

The new internal route carries full untimed/mixed ASR text to TranscriptSegment v0.1 without the legacy 120 ms word interpolation. Existing timed-word orchestration also now prepares serialization before consuming window/tail audio. A default application/coordinator listener has NOT been activated. The legacy recognizer port still cannot represent full text without words. These distinctions are acceptance limitations, not completed rollout work.

## 1. Verified repository and scope

- Worktree: `C:/file/meeting-intelligence-assistant`; branch `feat/audio-vad-pipeline`.
- HEAD: `6b93a1a76a9950777e01f215559cd97620274e00`.
- MERGE_HEAD: `e1b7fb170463a6df8b8a10be6f83b1331dbe5199`; the pre-existing unfinished merge remains unfinished. No unmerged index entries were found. This is not a new merge/commit.
- Incoming staged changes already existed (71 files in the staged diff). The resync patch in `vad_handoff_bridge.py` and its test were already unstaged. CP1 normalization, CP1 reports/tests and the existing cross-checkout test were already untracked. They are not Phase 2 changes.
- SHA-256 comparison against 69 pre-phase source/test/manifest files found only the three intended existing files changed: FSM, sliding-window slicer and streaming pipeline. CP1, prior resync patch/test, public ports/models/exports, adapters and dependency manifests are unchanged against that snapshot.
- Related source: `C:/file/VAD_ASR_Diarization`, imported read-only for contract/integration tests. That checkout already has extensive local/untracked work; this phase did not edit its source or data. Python imports/pytest may update cache files.
- No staging, commit, push, reset, clean, new dependencies, model changes, retraining or inference-strategy changes.

Related documents read: `INTEGRATION_PHASE_EVIDENCE_REPORT.md`, `INTEGRATION_PHASE_TEST_MATRIX.md`, `CP1_IMPLEMENTATION_REPORT.md`, `CP1_TEST_LOGS.txt`, `CP1_GIT_DIFF.txt`, plus the Phase 2 task attachment. Prior results were treated as historical and rerun.

## 2. File inventory

All repository-relative paths below are under `C:/file/meeting-intelligence-assistant/`.

| File | Change and technical reason |
| --- | --- |
| `packages/audio/src/meeting_audio/application/_observation_reliability.py` | NEW internal observation identity, CP1 result routing, conservative speaker evidence, candidate-state transaction, retained delivery outbox and completed-segment/diarizer binding. |
| `packages/audio/src/meeting_audio/application/reconciliation_fsm.py` | Private normalized entry points; FSM still allocates every transcript ID/sequence/revision/finalization. Reject mixing normalized and legacy lifecycles on one FSM. Existing timed-word behavior otherwise retained. |
| `packages/audio/src/meeting_audio/application/streaming_pipeline.py` | Candidate FSM and serialized payload preparation before audio consumption; cache successful inference across serialization failure; serialize public processing/closure calls with one async lock. |
| `packages/audio/src/meeting_audio/application/sliding_window.py` | Private non-consuming tail preview; public drain result/timestamp/padding/pure-overlap semantics retained. This avoids consuming tail before inference and avoids copying a RingBuffer containing a thread lock. |
| `packages/audio/tests/unit/test_observation_reliability.py` | NEW M1–M4 cases, identity, text, speaker policy, faults and concurrency. |
| `packages/audio/tests/unit/test_phase2_pipeline_transaction.py` | NEW five fault/recovery tests for the existing pipeline. |
| `packages/audio/tests/integration/test_phase2_transcript_path.py` | NEW 15 opt-in cases using actual external VAD/handoff/service/projector and coordinator event class through public transcript serialization. |
| `packages/audio/docs/INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md` | This report. |
| `packages/audio/docs/INTEGRATION_PHASE2_TEST_LOGS.txt` | Actual commands, output and exit codes, including failed intermediate runs. |
| `packages/audio/docs/INTEGRATION_PHASE2_GIT_DIFF.txt` | Phase-only implementation/test diff, including new untracked files; excludes prior merge/resync/CP1 changes. |
| `packages/audio/docs/INTEGRATION_PHASE2_TEST_MATRIX.md` | Exact 59 new pytest IDs, inputs, assertions and actual results. |
| `packages/audio/docs/INTEGRATION_PHASE2_RESULTS.xml` | Machine-readable final focused pytest results used to produce the matrix. |

## 3. Architecture and data flow

Before, two separate paths existed:

```mermaid
flowchart LR
  A[StreamingPipeline window] --> B[SpeechRecognizerPort: timed words only]
  A --> C[SpeakerDiarizerPort: dominant speaker]
  B --> D[ReconciliationFSM]
  C --> D
  D --> E[Serializer / TranscriptSegment v0.1]
  F[External VAD / SpeechSegmentAudio] --> G[ASR service / projector: full text plus optional words]
  G --> H[Legacy word conversion / attribution boundary]
```

After, the timed-word path remains compatible and gains safer commit ordering. The additional internal integration consumes existing completed ASR results; it does not perform ASR inference or replace that path automatically:

```mermaid
flowchart LR
  V[Existing multi-band VAD] --> S[SpeechSegmentAudio crop]
  S --> A[Existing ASR service and projector]
  A --> N[CP1 normalization: original text and optional alignment]
  S --> D[Existing diarizer: speaker turns]
  N --> B[CompletedSegmentBridge / ResultTranscriptRouter]
  D --> B
  B --> F[FSM private normalized batch entry]
  F --> T[Existing serializer / TranscriptSegment v0.1]
  T --> O[In-memory retained outbox]
```

`accept_completed(segment, projected, identity, ...)` is the implemented internal completed-segment binding. `accept_coordinator_event(event, **context)` accepts the actual existing event shape and validates its completed projected result/text; the caller must supply original content/audio identity and bounds. A test instantiates the real TranscriptEvent dataclass, not a running neural dual-track coordinator. No application startup listener or scheduler was changed.

Preserved: multi-band VAD, shared STFT, causal/non-causal algorithms, VAD segmentation/padding algorithms, ASR models/decoding/scheduling, diarizer/extractor/registry algorithms, existing aligner, public recognizer/diarizer ports and TranscriptSegment v0.1. No public exports were added. The normalized route and legacy route need separate lifecycle ownership; they must not feed the same FSM concurrently or alternate on it.

## 4. Identity and bounded ledger

Internal `Identity(session, epoch, source, ordinal, revision, content)` uses producer-supplied identities, not transcript IDs or timestamps-as-IDs. Source key is `(epoch, source)`; content key is `(epoch, content)`; ordering is `(epoch, ordinal)`. Acoustic support identity is the source's full acquired crop interval, attached to one replaceable evidence entry. A different source name alone does not prove acoustic independence.

- Exact retained duplicate returns no payload, no revision, no ledger mutation and no audio-commit callback.
- Same source/revision with different normalized content, metadata, final flag or turns is an explicit conflict.
- Higher source revision replaces its evidence in place; it is never an extra vote. Lower revisions and changed source-to-content/ordinal mapping are rejected.
- A new source must have a strictly newer ordinal. Out-of-order new sources are rejected, not buffered or fuzzy-merged. A revision may revise its retained source in the current epoch.
- Overlapping content intervals with different content IDs are rejected rather than text-deduplicated heuristically. Producer must establish shared content identity. Revised bounds cannot overlap another published content ID.
- Higher epoch finalizes valid prior output; sequence allocation continues. Flush closes the epoch, and duplicate flush emits nothing. A retained exact retry after flush remains a no-op.
- Default history limit is 256 records. History/content eviction retains monotonic retirement watermarks. Evicted identities are explicitly stale, never silently reapplied. Active/evidence/outbox exhaustion fails the candidate without silent loss. Finalized content may be evicted; active content is not silently evicted. Evidence is bounded per content, so the record bound is quadratic in the configured history limit, not a bound on arbitrary text bytes.

## 5. Text, timestamp and provenance

The route normalizes PROJECTED results as SESSION_ABSOLUTE; crop offsets are not added again. Original Python string content, whitespace and punctuation are preserved. Missing words/times remain absent in the normalized representation. Mixed alignment emits one full text unit without copying timed words and untimed text separately. Malformed pairs fail explicitly before committed FSM mutation. Empty result is recorded as empty observation, not interpreted as silence/finalization; whitespace-only text is explicitly rejected because v0.1 requires nonblank text.

Word-level partitioning requires COMPLETE exact character-span coverage and explicit MODEL provenance for every word. UNKNOWN/ESTIMATED numeric times cannot become model alignment merely by being present. The private structural aligner input permits missing ASR confidence to remain `None`; it does not use the legacy WordResult default confidence. The existing aligner uses temporal/speaker evidence to attribute words. Untimed text may get a whole-segment speaker only from homogeneous, non-overlap, positive-confidence evidence covering the full content interval. Otherwise speaker stays unknown.

The new route never calls `projected_words_to_word_results`; a test replaces that converter with a function that raises. Thus its legacy 120 ms interpolation cannot execute on normalized-route observations. The old converter is preserved for legacy callers, not claimed fixed globally.

Adapter review: `faster_whisper._parse_backend_words` defaults absent starts/ends/confidence to numeric values and the faster-whisper adapter only forwards segment words; full text without words can disappear at that legacy port. `whisper_cpp` distributes segment text tokens uniformly over segment time (minimum 10 ms step) and assigns 0.85 confidence. These are not verified model word alignment. Both adapters remain unchanged for compatibility. Their legacy WordResult port lacks provenance/optional full text. Removing synthesized behavior globally needs a separately reviewed port/adapter migration; new internal routing defaults provenance to UNKNOWN and requires explicit evidence for MODEL.

## 6. Speaker S1 and lifecycle

Existing temporal-overlap aligner is reused. Multiple turns, short turns and A/B/A are reconciled as one observation with multiple runs, not repeated window calls. FSM owns IDs, sequence, revisions and finalization through private methods. Joining emitted run texts exactly reconstructs original text; each timed run gets its own word time bounds.

S1 differs intentionally from legacy per-call anti-flicker: new-route identity is unconfirmed until the configured number of compatible, non-overlapping crop supports is proven. Unknown evidence breaks confirmation and may revise a tentative speaker back to unknown. A zero-confidence/ambiguous/overlap result cannot confirm a speaker. No confidence calibration or new probability threshold is claimed.

Support is conservatively the ENTIRE acquired crop; narrower disjoint support cannot be asserted by the caller. Repeated/revised/overlapping windows therefore cannot manufacture independent votes. **For the usual repeated observations of the same content interval, independent supports cannot be proven, so default threshold 3 can leave all speakers unknown.** No upstream independent-speaker evidence protocol was invented to bypass this. Threshold 1 is used explicitly in focused A/B/A/correction tests; the production default is unchanged. This is a material attribution limitation, not a measured diarization improvement.

Initial complete reliable alignment may partition a new content unit. Once published as one unit, later alignment never silently splits it into new IDs; incompatible partition evidence preserves unknown attribution. A text correction to an already multi-run unit is rejected unless a future approved stable-run mapping is available. Finalized units cannot be corrected/restructured; no unsupported v0.1 split/retract/replace events are generated.

## 7. Transaction and recovery semantics

Normalized route: validate -> deepcopy candidate FSM/ledger -> reconcile snapshots -> serialize every payload -> check outbox capacity -> optional atomic audio callback -> update actual FSM/ledger -> retain serialized payloads. The callback order is deliberately adapted: audio commit runs before FSM assignment, with no await between these steps, so a fail-before-mutation audio exception does not commit transcript state. An arbitrary partially mutating callback is NOT rollback-safe. Caller must retain the original completed segment/projected result until accept succeeds.

Serialization failures leave sequence/revision/evidence uncommitted. The completed bridge caches successfully acquired diarizer turns and retries serialization using the identical identity/turns. Pending acquisitions block other identities until retried. Source conflicts are checked before diarizer execution. A diarizer/reset exception, cancellation or invalid returned evidence can leave external state mutated; the bridge marks that epoch unusable and requires a higher epoch/reset before acquiring again. This is an explicit recovery boundary, not rollback of model state.

Router RLock serializes accept/flush/outbox; bridge async lock serializes diarizer acquisition. Use one bridge/router per session/FSM and do not reenter delivery callbacks or mutate its FSM externally. Delivery acknowledges each front payload only after callback success, retaining identical immutable ID/revision/text after callback failure. Callback success followed by process crash/network uncertainty may duplicate downstream effects. No persistent queue, network ACK protocol or cross-process exactly-once guarantee exists.

Existing StreamingPipeline: one async lock protects processing/closure; prepare candidate FSM and serialized payloads before advancing slicer/read pointer. A successful ASR+diarizer acquisition is cached until serialization and commit succeed. Retry with empty samples before feeding new audio; new samples are explicitly rejected while a successful acquisition awaits serialization. Closure previews tail without draining, then commits after both inference and final serialization. Already committed output stays pending across later failures, including a failed second window followed by close.

Legacy inference exceptions still follow the pre-existing port behavior: audio remains available, but a stateful recognizer/diarizer may have mutated during the failing gather and retry can call it again. Generic rollback cannot be added without a new port/state protocol. The normalized bridge's poisoned-epoch policy does not silently change legacy port semantics. Direct external ring writes/resets while inference is awaiting are outside the single-writer pipeline contract. The older RingBufferVADCoordinator feed-exception gap documented in the previous audit is also not claimed transactional by these changes.

## 8. Milestone checkpoints and runtime evidence

| Milestone | Verified result | Remaining boundary |
| --- | --- | --- |
| M1 identity | Duplicate/conflict/revision/order/epoch/retirement/capacity tests pass. | Producer must supply correct identity; stale history is rejected rather than indefinitely remembered. |
| M2 text route | Untimed/mixed/exact original text reaches public transcript; no 120 ms conversion or double projection; malformed data rejected. | Default legacy recognizer path cannot recover absent full text; no app rollout. |
| M3 speaker batch | A/B/A, short runs, threshold 1/3, unknown, overlap, revisions and partition freeze tested. | Default-3 confirmation on repeated same-content crops conservatively remains unknown; no DER claim. |
| M4 transaction | Injected serializer/audio/delivery/diarizer failures, close retry, output retention and concurrent duplicate acceptance pass. | Memory only; legacy failed-inference model side effects not rollbackable. |
| M5 integration | 8/16 kHz, chunk 137/1600, actual VAD/handoff/projector, service for untimed result, mixed/malformed cases, resync, coordinator event class, flush/reset, public serializer pass. | Acoustic decoder and speaker turns are deterministic doubles; coordinator runtime/model scheduling not activated. |

Actual final results: 59 new focused tests passed; CP1 56 passed; audio package 422 passed; repository 436 passed; external `test_asr_adapter_architecture.py` 14 passed; changed-file Ruff and `git diff --check` passed. The aggregate suites include the focused tests and must not be added together. Exact case IDs/assertions are in the matrix; raw command output/exit codes are in the logs; the focused XML has 59 cases.

Fail-before/pass-after: three new pipeline tests initially failed because a window serializer failure advanced read pointer to 1500, tail inference failure advanced it to 1000, and tail serializer failure emptied the buffer. They pass after candidate/preview commit ordering. An intermediate implementation incorrectly deep-copied the ring's thread lock; the test run caught it and the private tail preview replaced that approach. Other initial failures were test-harness mistakes (using `id` instead of public `segment_id`, and ignoring handoff.feed output); these were corrected, not presented as production defects.

Real data used: first 5 seconds of `C:/file/VAD_ASR_Diarization/test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000001.mp3`, decoded to mono and resampled with existing scipy to 8/16 kHz. Actual VAD produced speech crops and the structural route completed. ASR transcript and turns are fake in this test. This does not verify recognition accuracy, consonant retention, diarization quality, WER/CER/DER, latency or production readiness. The rest of test_data was not benchmarked.

## 9. Acceptance status and next gate

VERIFIED: text preservation on the new internal route, legacy timed-word regression behavior, no duplicate votes/revisions, conservative overlap/unknown behavior, FSM identity ownership, no finalized restructuring, tested serialization/close recovery, unchanged public schema/ports/dependencies.

LIMITED: integration is available through internal completed-result/event entry points and exercised end-to-end in tests; production application listener/default recognizer routing is not switched. Stateful inference rollback remains unavailable; repeated same-content evidence does not prove speaker independence; real-model accuracy remains UNVERIFIED. Therefore an unconditional Phase 2 PASS would overstate the result.

PROPOSED next gate: review the application's actual completed-result listener/producer identity mapping and the speaker-evidence confirmation contract before enabling this route in the live application. A legacy port migration, public transcript restructuring or changed model/inference strategy requires separate approval. Stop after this Phase 2 report; no commit/push performed.
