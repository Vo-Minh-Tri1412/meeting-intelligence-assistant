# Phase 3 — Application Integration, Runtime Reliability & Release Gate

2026-11-05. **Internal opt-in integration: PASS WITH LIMITATIONS. Production release: NEEDS REMEDIATION. Default route remains disabled.** See `INTEGRATION_PHASE3_RELEASE_GATE.md` for decisions that are not implied by passing tests.

## Verified state and evidence read

Repository `C:/file/meeting-intelligence-assistant`, branch `feat/audio-vad-pipeline`, HEAD `6b93a1a76a9950777e01f215559cd97620274e00`, MERGE_HEAD `e1b7fb170463a6df8b8a10be6f83b1331dbe5199`. The existing unfinished merge/staged changes remain; 71 files in the staged diff, no unmerged index entries. No staging, commit, push, reset or clean was performed.

Read the Phase 2 implementation report, test matrix, log results and diff boundary, then inspected actual API startup/settings, coordinator listener/feed/flush/resync/reset/close/query paths, completed-result bridge, normalization, diarizer/registry/turn semantics and tests. The Phase 2 historical 436-test baseline was freshly rerun and passed before changes. Phase 2 documents are retained as historical evidence, not rewritten to imply rollout.

A pre-phase SHA-256 snapshot covers 80 existing Python source/tests/public contracts/manifests. Only `apps/api/src/meeting_api/main.py`, `apps/api/src/meeting_api/settings.py` and the Phase 2 `_observation_reliability.py` differ afterward. CP1, FSM, slicer, StreamingPipeline, prior resync correction/tests, adapters, public transcript/ports and dependency files remain identical. External `C:/file/VAD_ASR_Diarization` source/data were imported/read, not edited; Python/pytest can update caches. Source and report additions remain untracked, and existing dirty/untracked work is preserved.

## Exact implementation inventory

All paths below are relative to `C:/file/meeting-intelligence-assistant/`.

| File | Phase 3 change and reason |
| --- | --- |
| `apps/api/src/meeting_api/main.py` | Optional app-state attachment, room delivery helper shared with signaling, lifespan closes every attached session and surfaces an ExceptionGroup after independent shutdown failures. Existing routes/signatures remain. |
| `apps/api/src/meeting_api/settings.py` | `completed_audio_enabled=False`: explicit opt-in; no provider/model initialization. |
| `apps/api/src/meeting_api/_audio_integration.py` | NEW private application attachment, room/session ownership, existing RoomManager send boundary, unchanged TranscriptSegment in opt-in JSON envelope, per-recipient successful-send tracking across partial callback failures. |
| `packages/audio/src/meeting_audio/application/_coordinator_binding.py` | NEW existing coordinator listener/log adapter and serialized async lifecycle. Producer identity, retained crops, bounded queue, cancellation-safe producer task ownership and explicit failures. No coordinator/inference implementation duplicated. |
| `packages/audio/src/meeting_audio/application/_observation_reliability.py` | Add only a private head-identity outbox acknowledgement for the async single-consumer binding. Existing synchronous delivery API unchanged. |
| `tests/integration/test_phase3_application_audio.py` | NEW 41 application/listener/lifecycle/failure cases, including real coordinator, WebSocket and recorded audio. |
| `scripts/measure_phase3_runtime.py` | NEW repeatable synthetic state/speaker/connected-app workload measurement; no pretrained model inference or training. |

Evidence additions: this report; `INTEGRATION_PHASE3_TEST_LOGS.txt`; `INTEGRATION_PHASE3_GIT_DIFF.txt`; `INTEGRATION_PHASE3_TEST_MATRIX.md`; `INTEGRATION_PHASE3_RELEASE_GATE.md`; `INTEGRATION_PHASE3_RESULTS.xml`; `INTEGRATION_PHASE3_PERFORMANCE.json`. The implementation/test diff is generated against the phase-start file contents, including the previously untracked Phase 2 module, so earlier changes are not misclassified as Phase 3.

## Actual startup-to-transcript call graph

**Before and still by default:** `meeting_api.main.app -> create_app(Settings()) -> health + WebRTC signaling`. Neither the existing StreamingPipeline nor external ASR coordinator was initialized at startup. Health still truthfully describes the default foundation configuration. There was no server PCM ingress to connect by merely importing the tested Phase 2 classes.

**Now, opt-in only:** application startup installs a private attachment factory when `completed_audio_enabled=True`. The embedding application must supply an existing, fresh coordinator and existing diarizer. No default backend is selected, copied or loaded. This is executable application wiring, not an assumed live class.

```mermaid
flowchart TD
  A[create_app: completed_audio_enabled true] --> B[app.state.attach_completed_audio]
  B --> C[Fresh existing DualTrackASRCoordinator + existing diarizer]
  D[Application-owned PCM: binding.feed] --> C
  C --> V[Existing VAD/handoff + streaming/offline scheduling]
  V --> E[Existing completed event producer]
  E --> L[set_event_listener: notification / previous listener chain]
  E --> R[get_events + get_utterance recovery source]
  L --> R
  R --> Q[Retained event + crop + stable Identity]
  Q --> N[CompletedSegmentBridge / CP1 normalization / speaker turns]
  N --> F[Existing ReconciliationFSM / serializer]
  F --> O[Phase 2 retained TranscriptSegment outbox]
  O --> M[RoomManager shared send boundary]
  M --> W[Existing /api/ws/room_id WebSocket]
```

The same RoomManager `_send_to` is used by ordinary signaling broadcast and opt-in transcript delivery. The latter keeps successful recipients acknowledged per head payload so retry after another recipient fails does not resend to recipients whose previous send returned successfully. The opt-in JSON envelope is `{"type":"transcript","segment":<TranscriptSegment v0.1>}`. A real TestClient WebSocket validates receipt/schema; browser rendering/consumer ACK support is NOT verified. Existing generic signaling already relays typed JSON dictionaries, so this additive opt-in message does not modify its routes or existing message behavior. It is not a new audio transport protocol.

The internal attachment API is intentionally not a new HTTP/WebSocket PCM endpoint. Authorization, transport framing and production browser ingestion/consumer behavior need a separate transport contract/release gate. No public port signature or transcript schema has been migrated.

## Identity mapping and ownership

| Source concept | Binding value / rule |
| --- | --- |
| Session | Explicit coordinator `session_id == room_id == FSM meeting_id`. No identity derived from text or timestamps. |
| Epoch | Binding-owned monotonic integer, incremented only after successful reset/resync old-output completion. |
| Source | `utterance:<event.utterance_id>`, stable across replay and source revisions. |
| Content / ordinal | Producer utterance ID, ordered in its epoch. Different overlapping IDs fail explicitly, never fuzzy-merged. |
| Revision | Exact producer integer `event.revision`, including authoritative/promoted events. It is not the public transcript revision. |
| Transcript identity | Still allocated only by the existing FSM. Sequence continues across binding epochs; reset does not allocate a competing ID system. |
| Evidence | Existing Phase 2 full-crop support semantics; source revision replaces its evidence instead of gaining another vote. |

Attach before producer execution; adopting a pre-existing log without a checkpoint is rejected. One binding owns a coordinator; duplicate attachment is rejected, even across applications. One app room retains one session binding, including after close, to prevent accidental same-room identity reuse. A process restart has no persisted ledger/counter; a new session/meeting identity is required. Cross-process identity restoration is not implemented.

The listener does minimal work under producer locks and chains any pre-existing listener, retaining its exception text. Actual work is recovered from the producer's existing public event log and retained utterance crop, so swallowed/replaced listener exceptions do not silently erase completed events. No second coordinator or event broker was built. External direct feed/reset/log mutation after attachment violates exclusive ownership and cannot be made correct by timestamps.

Async completed events are queued/sorted by source/revision and held while lower-source offline work is pending. If an earlier completed event is unavailable to the bounded queue, the binding fails explicitly rather than publishing a later source as though ordering were correct. Queue sizing and retry policy must accommodate admitted async work. The tests demonstrate actual out-of-order async completion with the existing scheduler; arbitrary out-of-order retained-history recovery is not promised.

## Before/after runtime corrections and failure traces

| Scenario | Verified behavior / boundary |
| --- | --- |
| Completed/replayed event | Existing event -> retained exact identity -> bridge -> outbox -> actual application delivery. Exact replay emits nothing, acquires no extra speaker evidence and changes no revision. |
| Revised event | Same source/content identity with higher producer revision corrects the tentative public segment using the same public ID and one higher public revision. |
| Conflict/stale/overlapping different content | Explicit exception; original committed transcript remains; rejected crop/event stays queued for inspection. No fabricated merge. |
| Missing/mixed timing | Original string reaches public segment exactly. Numeric projected times are not projected again; absent alignment/confidence remains absent in normalized state. No legacy 120 ms converter is used. |
| Serializer failure | Producer may already have consumed input, but its utterance crop and the binding's copied crop remain retained. No FSM commit; successful diarizer result cached; resume uses the same identity and does not infer again. |
| Callback/recipient failure | Serialized head remains pending. Resume retries that exact ID/revision/text; successful recipients are skipped. No recipients is an explicit retryable error, not a successful no-op. |
| Listener exception | Producer log is authoritative recovery source; listener success is not treated as delivery ACK. |
| Sync offline inference failure | Inspection/test found the existing producer returns ERROR without recording/dispatching it on this path. Binding also inspects returned events and exposes `last_producer_error`; source crop remains on the utterance. It does not invent a transcript or change inference fallback strategy. |
| Empty completion | Distinguished as `empty_completed`, records an empty observation, emits no fake text and does not treat it as an inference error. |
| Producer worker cancellation | Shielded worker and original copied input remain owned. Resume awaits the same task; it never feeds the input a second time. |
| Producer exception after possible mutation | Original input retained; automatic replay forbidden. Requires explicit session recovery; generic backend state rollback is unavailable. |
| Diarizer exception/cancellation after possible mutation | Phase 2 poisons that epoch. Crop remains queued. The connected binding cannot automatically rehome this pending content into a new epoch without a recovery/mapping policy; new-session/manual recovery is an explicit release limitation. |
| Delivery cancellation | Unacknowledged serialized head survives. A callback that sent bytes but then cancelled/threw has an uncertain remote outcome; no exactly-once claim. |
| EOF/close | Explicit producer.flush before producer.close (existing close marks closed before attempting its own flush). Wait for offline/refinement completion before public finalization. Repeated flush/close emit no extra final revision. |
| Resync/reset retry | Keep transition identity while producer work/drain/delivery is pending. Retry same operation/index without running producer reset/resync twice. Old epoch content finalized before epoch increments; old producer records excluded from new epoch predecessor checks. |
| Async resync | Preflush outside the producer resync's outer lock allows offline completion callbacks to acquire it; pending old jobs prevent epoch commit. Source code remains untouched. |
| App shutdown failure | Attempt every independent session; expose ExceptionGroup if any close fails. Pending outputs remain in the application object, not durable storage. Process exit/restart can lose them. |

Public feed/flush/reset/resync/close operations are serialized per binding using one async lock. Synchronous producer operations run in a worker thread; no callback awaits while holding the producer's locks. The Phase 2 router retains its own lock and exclusive outbox consumer. Source cursor/dtype/shape/finiteness/size checks reject invalid acquisition before producer mutation where possible. No partially mutating audio-commit callback is introduced: recovery retains already acquired producer crops instead of claiming rollback of its consumed stream position. Phase 2 atomic/fail-before-mutation callback tests remain in full regression.

Queue defaults are 32 event/crop records and 32 MiB admitted input/crop bytes, configurable at attachment. Oversized input is rejected before acquisition; an oversized completed crop remains retained by the producer and causes an explicit gate. Queue fullness stops cursor advancement and applies audio backpressure. The existing producer event/utterance log remains an unbounded external owner; this is not a whole-process memory bound.

## Speaker evidence: observed semantics and gate

Actual PyannoteDiarizer uses 500 ms subwindows with 250 ms step and the existing OnlineSpeakerRegistry; confidence is embedding confidence for a new cluster, or clamped cosine similarity multiplied by embedding confidence for a match. It is not demonstrated to be a calibrated speaker probability. Short embeddings below the registry's 250 ms minimum and ambiguous overlaps remain unknown. Adjacent same-speaker turns may merge; the public turn representation does not prove independent subwindow support. Registry observation_count can count overlapping subwindows, so it cannot be converted into independent FSM votes.

Measured with the actual diarizer/registry logic and synthetic fixed embeddings: **32/32 raw content units had a homogeneous named speaker; 0/32 public units confirmed; 32/32 stayed unknown at unchanged threshold 3; registry counted 96 observations.** No real speaker model ran. Independent evidence for repeating the same content crop cannot be established from these turn/confidence fields. The runtime defaults timing provenance to UNKNOWN, so timed ASR output also cannot silently enable trusted multi-speaker word partitioning. Multi-turn input is preserved conservatively as unknown full text. Phase 2 trusted-fixture A/B/A tests still verify partition correctness; that is different from activating it on this producer.

No threshold, confidence calibration or diarization algorithm was changed. A materially different policy (e.g. confirmation across distinct non-overlapping content units plus an approved provenance source) requires a separate review with real accuracy tests and a defined correction/finalization window. At threshold 3, waiting for three distinct units implies at least two subsequent-unit delays; no measured accuracy benefit is claimed. Registry speaker IDs reset on an epoch, so stable cross-epoch person identity is also not proven by matching labels.

## Performance and long-meeting measurements

Repeatable command and full numbers are in the logs and `INTEGRATION_PHASE3_PERFORMANCE.json`. Windows, Python 3.12.15; synthetic transcripts/crops; no controlled machine load or production SLA. Candidate timings include prepare/deepcopy/serialization/outbox delivery. Reported candidate percentiles use the final 100 of 600 closed-content observations.

| Workload | Observed result |
| --- | --- |
| Closed history limit 32, tracemalloc on | p95 27.31 ms; retained 32 history + 32 content records; current traced 415,885 B, peak 569,793 B. |
| Closed history limit 256, tracemalloc on | p95 193.59 ms; retained 256 + 256; current 1,008,336 B, peak 2,268,604 B. |
| Same limit 256, tracemalloc off | p50 27.05 ms, p95 42.52 ms, max 57.40 ms. The declared 50 ms p95 structural design target passed this run; instrumentation substantially changes timing. |
| 4-thread identical-retry workload, 256 calls | p95 0.00643 ms; fast-path lock/retry only, not distinct observations or model concurrency. |
| 10 connected bulk feed+flush runs, 3 s audio/run | p50 69.87 ms, p95 89.48 ms, max 90.32 ms. Actual app/coordinator/VAD/projector, fake acoustic/turn outputs and in-memory recipients. This is processing wall time, not speech-onset, real-model, network or user-visible latency. |
| Default unfinished-content capacity | 256 units accepted; the 257th fails `active content capacity exhausted; nothing discarded`. Application test with limit 1 also verifies the next acquired crop is retained. |

Closed-unit history is bounded and retired identities are not reapplied. The connected application deliberately keeps units tentative until EOF/explicit epoch closure to allow producer revisions. Therefore a long live meeting accumulates active units and hits the 256-unit gate; the direct closed-unit workload is NOT proof that long application meetings are ready. Simply raising a limit increases memory/copy cost and does not resolve the finalization/revision contract. No automatic force-finalization, eviction of active content or architecture replacement was introduced to conceal the gate.

Additional operational risks: get_events copies a growing producer log; utterance audio remains retained upstream; app session objects remain registered until app disposal; disconnected-recipient shutdown can block delivery; trace measurements do not bound the full model/producer footprint. Real ASR/diarization and long-duration multi-session lock contention remain NOT VERIFIED. The measurements justify a bounded-retention/finalization design gate and further profiling, not speculative production optimization.

## Verification and completion

Fresh final results: **41 Phase 3 tests passed; 477 repository tests passed; 422 audio-package tests passed; 14 external ASR adapter architecture tests passed; changed-file Ruff and git diff --check passed.** Counts overlap. The 41-case matrix/JUnit provide exact IDs and assertions. Phase 2 CP1/window/tail/overflow regressions are included in the audio/full suites; Phase 3 adds actual application tail-failure, resync, listener, broadcast, cancellation and shutdown coverage.

Two connected recorded-audio cases use the first 5 seconds of `C:/file/VAD_ASR_Diarization/test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000001.mp3`, mono/resampled to 8/16 kHz in 1,600-sample chunks. Waveform, VAD, handoff, coordinator and projector are real. Offline text, streaming acoustics and speaker outputs are test doubles. WER/CER/DER, consonant retention, hallucination rates and real-model latency are not measured.

Fail-before/pass-after evidence includes the initial epoch predecessor bug caught in both sample rates, and a real producer-contract discrepancy where sync inference failure was absent from its listener/log; the binding now captures the returned ERROR. Intermediate `_backend` versus public `backend` fixture errors and Ruff import-format failures are preserved as test/tool mistakes, not presented as production defects.

Largest safe implementation is delivered. Remaining rollout decisions are in the release gate. Primary next action: approve the bounded transcript finalization/revision and pending-audio recovery policy before attempting long meetings or default activation. Stop after Phase 3 reporting. No commit/push/default activation.
