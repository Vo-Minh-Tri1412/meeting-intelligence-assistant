# Integration phase — evidence report

**Checkpoint: partial implementation; implementation paused for audit.** Audit date: 2026-11-05, Asia/Saigon. The completed production correction preserves spans returned by VAD resync. Missing timestamps and multi-turn live transcript routing remain undecided and unimplemented.

Evidence: [terminal logs](INTEGRATION_PHASE_TEST_LOGS.txt), [phase diff and Git snapshot](INTEGRATION_PHASE_GIT_DIFF.txt), [individual test catalog and matrix](INTEGRATION_PHASE_TEST_MATRIX.md).

## 1. Baselines and scope

| Baseline | Meaning |
|---|---|
| HEAD `6b93a1a76a9950777e01f215559cd97620274e00` | target branch before the uncommitted merge |
| MERGE_HEAD `e1b7fb170463a6df8b8a10be6f83b1331dbe5199` | incoming audio-streaming-pipeline |
| Git index | merged source before this phase's implementation correction |
| Working tree | corrected bridge, added regression and opt-in integration tests |

A comparison against HEAD includes thousands of lines introduced by the preceding merge. Those lines are NOT attributed to this phase. The implementation diff is the working-tree/index comparison plus the two previously untracked phase files. Compared with the incoming branch, only one production file differs: `vad_handoff_bridge.py`. No commit/push was performed.

The audit itself writes only the four requested evidence documents. Test runs can create caches. For BEFORE replay, code from the index is executed in a separate process and its method assigned in memory; no source file is reverted or edited. Git blob hashes of the three source/test files match those captured before the audit.

## 2. Complete phase file inventory

All paths below are absolute. For code hunks, see the diff evidence file. Source line links refer to the current working tree.

| File path | Module/function | Before/problem | Exact change | Reason | Impact | Regression risk |
|---|---|---|---|---|---|---|
| [C:/file/meeting-intelligence-assistant/packages/audio/src/meeting_audio/application/vad_handoff_bridge.py](C:/file/meeting-intelligence-assistant/packages/audio/src/meeting_audio/application/vad_handoff_bridge.py) | RingBufferVADCoordinator.pump_available | resync return discarded; old epoch's pending segment can disappear | add spans list, collect non-None resync result, extend with feed result, return combined list; import Any/cast | preserve old-epoch finalization | callers now receive previously lost spans before new-epoch spans | legacy None path tested; downstream consumers must accept multiple spans; malformed non-iterable return still errors; feed failure after resync not covered |
| [C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_vad_handoff_bridge.py](C:/file/meeting-intelligence-assistant/packages/audio/tests/unit/test_vad_handoff_bridge.py) | test_overflow_preserves_old_epoch_spans_before_new_epoch_output | old tests used resync returning None, so loss was invisible | add FinalizingVAD double and exact old/new ordered assertion, repeated flush expectation | guard the actual defect | test only | does not emulate neural inference or native failures |
| [C:/file/meeting-intelligence-assistant/packages/audio/tests/integration/test_existing_vad_asr_bridge.py](C:/file/meeting-intelligence-assistant/packages/audio/tests/integration/test_existing_vad_asr_bridge.py) | existing_source, waveform, KnownTurns, two parametrized test functions | no checks through existing sibling VAD/ASR modules | new opt-in fixture and 6 crop/projection cases + 2 real-resync cases | check both sample rates and actual structural contracts | tests import external dirty checkout; no code copied | skip without env; not a self-contained released-package test; fake decoder/turns limit conclusions |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_CHECKPOINT.txt](C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_CHECKPOINT.txt) | phase record | no phase record | adds verified results, commands, unresolved contract decisions | traceability | docs only | current audit provides more precise coverage limits |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_EVIDENCE_REPORT.md](C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_EVIDENCE_REPORT.md) | this report | requested evidence not assembled | audit deliverable | reviewability | docs only | snapshot becomes stale after changes |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_TEST_LOGS.txt](C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_TEST_LOGS.txt) | captured terminal records | original phase outputs existed in chat, not saved raw logs | saves fresh audit output, commands, exit codes | reproducibility | docs only | fresh replay is distinguished from historical original run |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_GIT_DIFF.txt](C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_GIT_DIFF.txt) | diff / status / hashes | staged merge and phase changes can be confused | stores phase diff, untracked-file diffs, staged stats and source hashes | scope control | docs only | generated unified diffs for untracked files are labeled |
| [C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_TEST_MATRIX.md](C:/file/meeting-intelligence-assistant/packages/audio/docs/INTEGRATION_PHASE_TEST_MATRIX.md) | 321-case catalog and explicit coverage | summary counts hid untested dimensions | exact node IDs, inputs/checks, statuses, source links and evidence | avoid overstated coverage | docs only | AST excerpts are abbreviated; full test source remains authoritative |

**Earlier merge preparation, not phase code changes:** `packages/audio/pyproject.toml` retains the user's SciPy requirement; `uv.lock` was resolved; three existing test files had trailing blank lines removed; `MERGE_VAD_ASR_DIARIZATION_STATUS.txt` was added. The index also contains 70 incoming-merge paths. Their full names/stats and the scope distinction appear in the Git evidence; they are not additional implementation repairs.

## 3. Resync overflow: BEFORE / AFTER

Important distinction: the speech begins before overflow, but may not yet have been emitted as a finalized segment. `VADIngestAdapter.resync()` finalizes that pending speech and returns the old-epoch span. The defect was in the bridge losing that returned value.

```mermaid
flowchart LR
    A["Epoch 0: speech active before overflow"] --> B["Ring overflow moves read pointer"]
    B --> C["VAD.resync(resume): finalize old epoch, reset VAD"]
    C --> D["old_spans returned"]
    D --> E["BEFORE: return value ignored"]
    E --> F["feed retained audio; return new_spans only"]
    D --> G["AFTER: append old_spans to output"]
    G --> H["feed retained audio; append new_spans"]
    H --> I["output = old_spans then new_spans"]
```

**Old code (Git index):**

```python
first_sample_index = self._ring_buffer.read_pointer
if first_sample_index != self._expected_sample_index:
    self._vad_ingest.resync(first_sample_index)

samples = self._ring_buffer.read(n_read, advance=True)
self._expected_sample_index = first_sample_index + int(samples.size)
return self._vad_ingest.feed(samples, first_sample_index)
```

**New code (working tree):**

```python
first_sample_index = self._ring_buffer.read_pointer
spans: list[TSpan] = []
if first_sample_index != self._expected_sample_index:
    finalized = cast(Any, self._vad_ingest).resync(first_sample_index)
    if finalized is not None:
        spans.extend(finalized)

samples = self._ring_buffer.read(n_read, advance=True)
self._expected_sample_index = first_sample_index + int(samples.size)
spans.extend(self._vad_ingest.feed(samples, first_sample_index))
return spans
```

The local cast bypasses the existing structural protocol's inaccurate None annotation at this compatibility seam. It is not runtime validation and does not change the public protocol declaration. A future approved typing correction can replace it.

### Deterministic example (unit regression)

| Stage | Input/state | BEFORE | AFTER |
|---|---|---|---|
| Initial write | capacity 100, write 60 samples | consume [0,60), epoch 0 | same |
| Overflow | write 120; absolute write end 180 | oldest 20 overwritten; next read starts 80 | same |
| resync(80) | test VAD finalizes old [0,60), epoch 0 | returned list discarded | append old [0,60), epoch 0 |
| feed [80,180) | test VAD emits [80,180), epoch 1 | return new only | append new after old |
| Final output | expected two spans | [(80,180,1)] — FAIL | [(0,60,0),(80,180,1)] — PASS |
| Legacy adapter | resync returns None | feed output only | None check skips extension; feed output unchanged |

Raw BEFORE replay failure:

```text
At index 0 diff: _FakeSpeechSpan(start_sample=80, end_sample=180, epoch=1)
!= _FakeSpeechSpan(start_sample=0, end_sample=60, epoch=0)
1 failed in 0.40s
```

This is a fresh execution of the pre-fix method loaded from Git index, not a forged or historically archived log. Complete original terminal output is in BEFORE.

### Real VAD trace (synthetic waveform)

| SR | Feed until | Overflow write / retained capacity | Resume | Old-epoch span actually returned |
|---|---:|---|---:|---|
| 8000 | 12000 samples = 1.5s | 16000 / 8000 samples | 20000 = 2.5s | SpeechSpan(5520,11920,epoch=0) |
| 16000 | 24000 samples = 1.5s | 32000 / 16000 samples | 40000 = 2.5s | SpeechSpan(11040,23840,epoch=0) |

Old span seconds are [0.69,1.49) for both sample rates. This does not claim acoustically exact human-speech onset/offset. The new audio is silence, so the real trace need not contain a new speech span. The unit regression separately tests the two-nonempty-list ordering. Duplicate trace lines come from reference and bridge instances, not duplicate bridge emission.

## 4. Integration data path and actual boundary reached

```mermaid
flowchart LR
    A["Synthetic waveform: seed 42, 3s, 8/16k"] --> B["REAL RingBuffer + bridge"]
    B --> C["REAL VADIngestAdapter + existing multiband VAD"]
    C --> D["REAL VADSegment + make_speech_segment_audio"]
    D --> E["REAL ASRTranscriptionService"]
    E --> F["TEST DOUBLE FakeASRBackend: timed tokens"]
    F --> G["REAL ASRResultProjector"]
    G --> H["REAL diarize_speech_segment_words + aligner"]
    I["TEST DOUBLE KnownTurns: speaker-01"] --> H
    H --> J["AttributedWord[]: tested boundary"]
    J -. "not wired/tested by these 8 cases" .-> K["Live FSM + TranscriptSegment serializer"]
```

Production VAD and ASR contract/service modules are imported from `C:/file/VAD_ASR_Diarization`. Its production ASR decoder is NOT invoked; `FakeASRBackend` supplies synthetic token times. `KnownTurns` does not extract embeddings or recognize speakers. Imported service/projector/aligner behavior is real; model accuracy is unverified.

Six cases compare chunk-fed VAD spans with the same VAD processing the whole waveform. This proves chunk consistency under the fixture, not detector accuracy. Their crop uses the complete original waveform; they do not prove streaming waveform retention/post-roll readiness. The reference is the same VAD implementation, not human ground truth.

## 5. Test commands and outcomes

| Group | Command / evidence section | Actual audit outcome |
|---|---|---|
| A: old regression | BEFORE in logs; in-memory Git-index method replay | 1 FAILED, exit 1; expected defect reproduction |
| A: current regression | uv run --locked pytest packages/audio/tests/unit/test_vad_handoff_bridge.py -vv | 4 PASSED, 0.66s, exit 0 |
| B–E: cross-checkout integration | env MIA_VAD_ASR_SOURCE_ROOT then pytest integration file -vv | eight exact cases PASSED, 6.40s, exit 0 |
| E: observed resync spans | TRACE_FIXED, real VAD wrapper prints resync return | 2 PASSED, 0.22s, exit 0 |
| F: full suite grouped | FULL in logs | 321 PASSED, 9.87s, exit 0 |
| F: full suite individual names | FULL_VERBOSE in logs | 321 PASSED, 10.61s, exit 0 |
| G: audio lint | uv run --locked ruff check packages/audio --output-format concise | All checks passed!, exit 0 |
| G: whitespace | git diff --check and git diff --cached --check | empty output, exit 0 |
| G: AST signatures | SIGNATURES in logs | unchanged True; changed signatures [], exit 0 |

A diagnostic first attempt had a PowerShell/Python quoting SyntaxError (TRACE, exit 1); it is saved without omission and corrected in TRACE_FIXED. It did not mutate source. The log contains no new ASR inference run.

The original implementation phase executed the same regression/integration groups and a 321-case suite in 3.66s, recorded in chat. Those historical raw outputs were not previously persisted. This evidence pack uses fresh executable re-verification and does not claim the new timings were the old timings.

The matrix lists **every one of the 321 executed test IDs**, purpose/setup/assertion excerpts and PASS evidence. It separately enumerates all four regressions and eight integration cases. A–E are overlapping coverage categories, not sums to add to 321.

## 6. Architecture preservation: diff-based verification

| Invariant | Diff / source evidence | Conclusion |
|---|---|---|
| Multiband VAD and causal/noncausal remain | only production delta is meeting_audio's bridge; external VAD files never edited in this phase | preserved within this phase; no claim that old external dirty changes were reverted |
| ASR models, decoding strategy, scheduling | no backend/coordinator/model config changes | preserved |
| Diarization architecture | no extractor/registry/turn algorithm/port change | preserved |
| Module boundaries | existing bridge consumes a richer actual resync return; no migration/copy or new production layer | preserved |
| Public signatures/contracts | AST comparison of function argument lists is equal; return annotations/declarations unchanged in the diff; TranscriptSegment, WordResult, SpeakerTurn untouched | preserved declarations; bug correction intentionally expands output to include formerly lost spans |
| Dependencies | no manifest/lock changes during implementation; SciPy/lock changes belong to preceding merge preparation | no new phase dependency; cross-checkout tests are opt-in |
| Git workflow | HEAD remains 6b93a1a; MERGE_HEAD remains e1b7fb1; merge uncommitted | no commit/push |
| Audit source preservation | three Git blob hashes unchanged before/after audit test runs | no source modifications during audit |

Source/test blob hashes:
- bridge: `79ae26a59d7ab84d54e624ec1e22b17d949cf77f`
- unit regression file: `6cce1a1371ef7dae9b5776403de69278b2904774`
- integration file: `a41e6df07688f09c9d23e6008ace6ce6f28488de`

The Git evidence includes status/stat/diff before these four evidence docs were written; they are explicitly added audit outputs, so that snapshot is not misrepresented as a post-delivery status. Existing untracked .idea/docs/presentations/tmp paths are not phase deliverables. No unrelated lint cleanup is performed.

## 7. Coverage and operational limitations

VERIFIED: resync success path preserves old spans, old/new ordering, legacy None support, real VAD chunk parity for selected inputs, interior 80ms crop samples, absolute word-start projection through real service, known-turn alignment, flush calls and cursor reset.

UNVERIFIED by the new eight tests:
- ASR word-end projection (not explicitly asserted there); human boundary accuracy.
- Real ASR WER/CER, diarization DER or real overlap detection.
- Multi-speaker turns reaching live transcript serialization.
- Runtime latency/throughput/concurrent ingestion guarantees.
- Stream post-roll waiting and retention (crop uses complete waveform).
- Start/EOF padding clipping in the six new crop cases.
- Full state reset/replay parity (only next_sample_index == 0 checked).
- Feed throwing after resync: current bridge can still consume ring data and lose local accumulated spans on that exceptional path. The patch is not a transactional delivery guarantee.
- Restart/process-crash exactly-once delivery.
- Public typing consistency of resync: None declaration remains, local cast used.

Tests use a mutable external working tree and environment-selected path. Without that environment variable the eight cases skip. Existing older tests cover some additional paths, but their passing is not new evidence that the whole deployed architecture is ready.

## 8. Pending A — missing word timestamp (not implemented)

**Current contract:** `ProjectedWordProtocol.start_s/end_s` permit None. Existing `WordResult` requires integer-valued timing fields in its declared shape; the shared `TranscriptSegment` instead can carry a whole segment's text and interval. Original Phase 6A says to retain untimed ASR text at segment/window level without fabricating word timing.

**Existing code, unchanged**, in `vad_handoff_bridge.py::projected_words_to_word_results`:
```python
cursor_ms = max(0, fallback_start_ms)
start_ms = max(0, int(round(pw.start_s * 1000.0))) if pw.start_s is not None else cursor_ms
end_ms = (
    max(start_ms, int(round(pw.end_s * 1000.0)))
    if pw.end_s is not None
    else start_ms + max(1, default_duration_ms)
)
cursor_ms = end_ms
```

Example with missing times and fallback_start_ms=1000: two words get [1000,1120), [1120,1240). These timings are fabricated by the adapter, not measured by ASR. They can bias word-speaker overlap and extend beyond actual audio.

**Proposed, awaiting approval:** converter explicitly rejects untimed words; orchestration preserves original text and real segment/window interval in the existing segment-level transcript route. Do not silently filter out words. Keep valid timed-word conversion unchanged. Missing confidence must not be interpreted as measured certainty.

| Component | Potential effect |
|---|---|
| projected_words_to_word_results | failure behavior changes for None times; signature could remain but compatibility still changes |
| diarize_speech_segment_words | must detect segment-level fallback before requiring WordResult |
| ASR result adapter / serializer | retain text, interval, source identity; choose known/unknown speaker from justified segment evidence |
| FSM consumers | cannot treat missing word times as per-word input; avoid bypassing ID/revision rules |
| Clients | must not display fabricated word-level timing or drop untimed transcript |

Needed tests, NOT yet added: all untimed; mixed timed/untimed; partial time pair; no text loss; segment ID/revision stability; no interval beyond crop; unknown speaker preservation; timed-path backward compatibility; EOF case. This audit does not implement a new fallback contract.

## 9. Pending B — speaker turns to live transcript (not implemented)

Current `StreamingPipeline` runs ASR + `diarizer.diarize(audio_slice)` and passes one `SpeakerResult` to `FSM.process_all(words, speaker)` per window. `diarize_turns` and `assign_speakers_to_words` exist separately.

FSM source:
```python
if new_speaker_id == current_speaker:
    self._pending_speaker = None
    self._stability_counter = 0
    return False
if new_speaker_id == self._pending_speaker:
    self._stability_counter += 1
else:
    self._pending_speaker = new_speaker_id
    self._stability_counter = 1
return self._stability_counter >= self._stability_threshold
```

Default threshold is 3. With current speaker A, a single window giving three B turn/word calls can count as three observations and prematurely confirm B. Under current window-based feeding, three different windows are needed. Subsequent calls can also change revision counts, token deduplication and finalized segment boundaries. `speaker_id=None` is treated as a differing label by this code; new routing cannot silently reinterpret it.

| Option (PROPOSED) | Compatibility / risk |
|---|---|
| Keep one window-level label; use turn attribution as auxiliary evidence | preserves FSM behavior; does not fulfill multi-speaker final transcript by itself |
| Add adapter grouping final attributed words into speaker runs | could use existing TranscriptSegment fields, but requires approved ID/sequence/revision/finalization ownership; cannot silently bypass FSM |
| Give FSM explicit per-window turn evidence | clearest counting semantics, but changes input contract and potentially state-machine behavior; requires approval and regression analysis |

Needed tests, NOT yet added: A/B within one window; repeated overlapping windows do not count the same evidence repeatedly; A/B/A jitter; threshold 1/3; uncertain/overlap labels; stable segment identity/revisions; no text loss across groups; finalization idempotency. No option is selected or implemented in this audit.

## 10. Result

This checkpoint demonstrates a narrow resync implementation repair plus stronger deterministic contract tests. It does not complete the four-work-item phase. No architecture/model replacement, missing-timestamp policy change, or multi-turn FSM redesign has been made. The pending choices above remain for user review before implementation.

