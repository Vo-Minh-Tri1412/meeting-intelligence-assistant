# Historical evaluation record

The measurements below describe the original author's benchmark environment. The full
benchmark corpus and original Vietnamese word-segmentation implementation were not supplied
in this PR. See the [current runbook](../RUNBOOK.md) for independently runnable checks.

---

# ASR Pre-Release Verification Gate Report (Phase 7C.5.5)
**Document ID:** `ASR-VERIF-7C-5-5-RELEASE-GATE`  
**Target:** Meeting Intelligence Assistant (MIA) — Multi-Band VAD + Three-Track ASR MVP  
**Audit Role:** Independent ASR Verification Engineer & Pre-Release QA Auditor  
**Date:** November 2, 2026 (Final Evidence Reconciliation & Corrections)  
**Repository:** `C:\file\VAD_ASR_Diarization`  
**Audited Base Commit:** `1c32dd08ac50be96d321c9200bcaf7142d197967` (*"feat: complete phase 7c vad ingest adapter & test suite"*)  
**Audited Branch:** `feat/vad-ingest-adapter`  
**Working-Tree State:** Uncommitted working tree containing full Phase 7A–7C.5.4.4 implementation  
**Companion Addendum:** [ASR_PRE_RELEASE_VERIFICATION_ADDENDUM.md](file:///c:/file/VAD_ASR_Diarization/ASR_Benchmark/Results/reports/ASR_PRE_RELEASE_VERIFICATION_ADDENDUM.md)

---

## 1. Executive Summary & Release Gate Verdict

### 1.1. Overall Release Verdict: `PASS WITH DOCUMENTED LIMITATIONS`

Following an independent, adversarial, and empirical audit of the Meeting Intelligence Assistant (MIA) Automatic Speech Recognition (ASR) Minimum Viable Product (MVP), the software runtime and architectural integration meet all functional correctness, concurrency, error isolation, and lifecycle stability requirements.

| Domain | Gate Decision | Evidence Level | Operational Scope & Bounded Conclusions |
|---|---|---|---|
| **Software Correctness & Lifecycle** | **PASS** | `TEST-VERIFIED` / `REAL-MODEL-VERIFIED` | 150/150 automated tests pass; gap/overlap monotonic sample tracking verified; clean shutdown verified under tested workloads. |
| **Native Runtime Concurrency** | **PASS** | `REAL-MODEL-VERIFIED` | Native C++ backends protected by mutex locks (`backend._lock`); bounded offline queue (capacity 6) rejects gracefully; drop invariants enforced. Under tested workloads, no race conditions or deadlocks observed. |
| **Model Output Quality (Available Corpus)** | **MEASURED** | `REAL-MODEL REFERENCE-BASED QUALITY — MEASURED ON AVAILABLE TEST CORPUS` | Evaluated on 62-clip test set (317.53s): S01 Syl-WER **11.66%**, S02 Syl-WER **4.42%**, S06B Syl-WER **2.27%** across 60 speech clips. General accuracy across unconstrained conversational audio remains unverified. |
| **Multi-Speaker Meeting Generalization** | **UNVERIFIED** | `UNVERIFIED` | **No natural multi-speaker meeting corpus evaluated**. Available clips are single-speaker read speech and synthetic noise controls. |
| **Speaker Attribution / Diarization** | **NOT APPLICABLE** | `UNVERIFIED` | Speaker IDs are 100% null (84/84 clips). VAD handoff contract (`SpeechSegmentAudio`) is available for integration; actual suitability for speaker embedding and diarization remains to be evaluated in Phase 8. |
| **Word-Level Alignment** | **UNAVAILABLE / UNVERIFIED**| `UNVERIFIED` | `words=None` contract preserved; reliable word timestamps are not produced by the current pipeline. |
| **Commercial / Legal Clearance** | **NOT CLEARED** | `DISCLAIMER` | Technical verification does **NOT** establish legal/commercial distribution clearance. Checkpoints for S01 and S02 carry **CC-BY-NC-ND-4.0** non-commercial licenses. |
| **Human Audio Verification** | **NOT PERFORMED** | `INSPECTION` | **HUMAN AUDIO REVIEW — NOT PERFORMED**. Audit relies strictly on programmatic, statistical, and ground-truth comparisons. |

---

## 2. Repository State, Audited Code Traceability, & Verification Environment

### 2.1. Git Working-Tree & Audited Source State
An exhaustive version-control audit establishes that the code verified in Phase 7C.5.5 represents the **uncommitted local working tree** of Phase 7C.5.4.4 resting on base commit `1c32dd08ac50be96d321c9200bcaf7142d197967`.
- **Git HEAD:** `1c32dd08ac50be96d321c9200bcaf7142d197967` (contains VAD pipeline up to Phase 5A; `ASR/` did not exist in HEAD).
- **Working Tree:** Exactly **32 production Python files** exist across the repository (18 in `ASR/`, 9 in `VAD/pipeline/`, 4 in `VAD/`, 1 in `Dictionary/`). Of these, exactly **21 files** constitute the ASR MVP subsystem, VAD handoff adapters, and modified noise estimator:
  - 18 untracked files in `ASR/` (coordinator, service, backends, schedulers, projectors).
  - 2 untracked files in `VAD/pipeline/` (`asr_contracts.py` and `streaming_handoff.py`).
  - 1 tracked but modified file in `VAD/` (`noise_estimator.py`, noise floor remediation).
  - 11 upstream tracked VAD/STFT files unchanged from HEAD.
- **Integrity Guarantee:** Zero production source files were modified during Phase 7C.5.5 verification. Cryptographic SHA-256 hashes for all 21 production files are permanently recorded in Section 1.2 of the companion [Addendum](file:///c:/file/VAD_ASR_Diarization/ASR_Benchmark/Results/reports/ASR_PRE_RELEASE_VERIFICATION_ADDENDUM.md).

### 2.2. Host System Hardware & Platform
- **Operating System:** Windows 11 Home Single Language (10.0.26100 N/A Build 26100)
- **Host CPU:** AMD Ryzen 7 5700U with Radeon Graphics (8 Cores, 16 Logical Processors, ~1.80 GHz base clock)
- **Host Physical Memory (RAM):** 15,703 MB (~16 GB DDR4)

### 2.3. Python Runtimes & Key Package Versions
- **Primary Runtime:** Python 3.12.15 64-bit (`ASR_Benchmark/.venv/Scripts/python.exe`)
- **Auxiliary Runtime:** Python 3.13.5 64-bit (`py` launcher, used for pure-Python mock suites)
- **Key Installed Packages:** `sherpa-onnx` 2.0.1, `faster-whisper` 1.2.1, `ctranslate2` 4.8.4, `onnxruntime` 1.22.0, `torch` 2.7.0+cpu, `soundfile` 0.13.1, `psutil` 7.0.0, `pytest` 8.3.5.

### 2.4. Pretrained Model Artifacts & Licensing
1. **S01 — Streaming RNN-T (Sherpa-ONNX):** `sherpa-onnx-streaming-zipformer-vi-2025-06-25` (Chunk 32 profile, FP16 ONNX, 84.2 MB total). License: **CC-BY-NC-ND-4.0**.
2. **S02 — Offline Transducer (Sherpa-ONNX):** `sherpa-onnx-zipformer-vi-2025-04-20` (150M profile, INT8 ONNX, 143.1 MB total). License: **CC-BY-NC-ND-4.0**.
3. **S06B — Offline Refinement (PhoWhisper Small):** `vinai/PhoWhisper-small` (CTranslate2 INT8, 483.9 MB total). License: **BSD-3-Clause**.

---

## 3. Test Reproducibility & Scope Reconciliation (WP1)

### 3.1. Reproduction of the Claimed 102/102 Hardening Test Suite
The hardening test suite previously reported in Phase 7C.5.4.4 was independently re-executed in Python 3.12:
- **Command:** `& "ASR_Benchmark/.venv/Scripts/python.exe" -m pytest tests/test_asr_canonical_pipeline.py tests/test_asr_edge_cases_consolidation.py tests/test_asr_native_concurrency.py tests/test_asr_phowhisper_backend.py tests/test_asr_refinement.py tests/test_asr_sherpa_offline_adapter.py tests/test_asr_sherpa_streaming_adapter.py tests/test_asr_transcript_reconciliation.py tests/test_dual_track_vad_asr_integration.py tests/test_vad_audio_handoff_integration.py -v`
- **Observed Result:** **102 passed in 65.31 seconds** (Task `task-44`, exit code 0).
- **Log File:** `C:\Users\minhq\.gemini\antigravity\brain\91353866-189e-411e-8175-0db858baecf5\.system_generated\tasks\task-44.log`
- **Verdict:** `TEST-VERIFIED` — 100% reproducible.

### 3.2. Repository-Wide ASR & Contract Test Reconciliation (102 vs 150 Tests)
In addition to the 102 tests from the hardening suite, 4 additional test files exist in `tests/`:
- **Command:** `& "ASR_Benchmark/.venv/Scripts/python.exe" -m pytest tests/test_asr_adapter_architecture.py tests/test_asr_offline_scheduler.py tests/test_vad_asr_contracts.py tests/test_vad_noncausal.py -v`
- **Observed Result:** **48 passed in 5.84 seconds** (exit code 0).
- **Combined All-in-One Command:** `& "ASR_Benchmark/.venv/Scripts/python.exe" -m pytest tests/test_asr_*.py tests/test_dual_track_vad_asr_integration.py tests/test_vad_audio_handoff_integration.py tests/test_vad_asr_contracts.py tests/test_vad_noncausal.py -v`
- **Total Repository ASR/Contract Tests:** **150 passed out of 150 tests (100% pass rate)**. (13 real-model tests, 137 mock/unit tests).

### 3.3. Test Classification: Real-Model vs Mock/Unit Tests

| Category | 102-Test Suite | Extended 48 Tests | Total (150) | Description |
|---|:---:|:---:|:---:|---|
| **Real-Model Inference Tests** | **12** | **1** | **13** | Instantiates native Sherpa-ONNX C++ runtime or PhoWhisper CTranslate2 runtime and feeds real acoustic waveforms. |
| **Mock / Synthetic Tests** | **90** | **47** | **137** | Uses synthetic numpy arrays, fake backends (`FakeStreamingASRBackend`), mock schedulers, or mathematical state contracts. |
| **Total** | **102** | **48** | **150** | All pass without errors or flaky timeouts. |

---

## 4. Dataset Inventory & Corrected Accounting (WP2)

### 4.1. Audio Dataset Composition & Stratification
The canonical dataset was audited directly against `dev_manifest.jsonl` and `test_manifest.jsonl`:
- **Total Audio Clips:** 84 | **Total Audio Duration:** 430.096 seconds (~7.17 minutes)
  - **Dev Split:** 22 clips, 112.564 seconds (Mean: 5.12s, Min: 1.51s, Max: 13.00s)
  - **Test Split:** 62 clips, 317.532 seconds (Mean: 5.12s, Min: 1.56s, Max: 14.14s)
- **Reference Transcription Types Across Repo:**
  - Speech Reference Clips: 81 (21 dev + 60 test)
  - Empty Reference Clips: 3 (1 dev: `008210` [3.02s] + 2 test: `010753` [1.56s], `011841` [3.72s])
- **Dataset Provenance & Origin:**
  - **Corpus-Wide Total (84 clips):** Exactly **73 clips** originate from FOSD (70 speech + 3 empty noise) and **11 clips** from `Vietnamese_MultiCondition_Pilot` synthetic noise/telephony.
  - **Dev Split (22 clips):** Exactly **17 FOSD clips** (16 speech + 1 empty noise) and **5 pilot clips**.
  - **Test Split (62 clips):** Exactly **56 FOSD clips** (54 speech + 2 empty noise) and **6 pilot clips**.
- **Speaker IDs:** **84 / 84 (100%) are null**. No speaker diarization ground truth exists.

### 4.2. Corrected 10-Category Test Set Accounting (62 Clips, 317.532s)

| Corpus Partition / Category | Total Clips | Total Duration | Speech Clips | Empty Clips | S01 Syl-WER (%) | S02 Syl-WER (%) | S06B Syl-WER (%) | Primary Metric / Evaluation Note |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|---|
| **I. Speech-Reference Categories** | | | | | | | | *(Levenshtein error rate against ground truth)* |
| `clean_speech` | 8 | 35.148 s | 8 | 0 | **2.54%** | **0.85%** | **0.00%** | Clean acoustic baseline (118 ref syllables) |
| `natural_conversation` | 8 | 23.832 s | 8 | 0 | **19.51%** | **3.66%** | **1.22%** | Fast conversational flow (82 ref syllables) |
| `code_switching` | 8 | 37.512 s | 8 | 0 | **32.43%** | **20.27%** | **10.81%** | English loanwords in Vietnamese (74 ref syllables) |
| `technical_vocabulary` | 8 | 34.380 s | 8 | 0 | **1.75%** | **0.88%** | **0.00%** | Domain jargon (114 ref syllables) |
| `numbers_and_dates` | 9 | 34.680 s | 9 | 0 | **6.25%** | **4.46%** | **0.00%** | Digit vs spelled number format (112 ref syllables) |
| `repeated_tokens` | 7 | 50.352 s | 7 | 0 | **14.60%** | **4.38%** | **0.73%** | Stutter and hesitation (137 ref syllables) |
| `long_form_speech` | 6 | 58.248 s | 6 | 0 | **12.21%** | **2.33%** | **0.00%** | Sustained speech (172 ref syllables) |
| `background_noise_8k` | 3 | 18.900 s | 3 | 0 | **8.82%** | **0.00%** | **5.88%** | Telephony 8 kHz noise (34 ref syllables) |
| `background_noise_16k` | 3 | 19.200 s | 3 | 0 | **17.50%** | **10.00%** | **20.00%** | Fullband 16 kHz stationary noise (40 ref syllables) |
| **Speech Subtotal** | **60** | **312.252 s** | **60** | **0** | **11.66%** | **4.42%** | **2.27%** | **Pooled over 883 reference syllables** |
| | | | | | | | | |
| **II. Confirmed Natural Noise Control** | | | | | | | | *(Zero VAD leakage / False Alarm evaluation)* |
| `no_speech_noise_03_011841` | 1 | 3.720 s | 0 | 1 | **N/A** | **N/A** | **N/A** | Confirmed natural noise; **0 VAD segments, 0 text leakage** |
| *(Dev control: `008210`)* | *(1)* | *(3.024 s)*| *(0)* | *(1)* | *(N/A)* | *(N/A)* | *(N/A)* | Resides in `dev_manifest.jsonl`; **0 VAD segments** |
| | | | | | | | | |
| **III. Ambiguous Empty-Reference Audio** | | | | | | | | *(Formant energy investigation)* |
| `no_speech_noise_02_010753` | 1 | 1.560 s | 0 | 1 | **N/A** | **N/A** | **N/A** | Contains 300–1200 Hz energy; triggers VAD (`"QUÂN ĐỊCH"`) |
| | | | | | | | | |
| **Test Set Grand Total** | **62** | **317.532 s** | **60** | **2** | **11.66%** | **4.42%** | **2.27%** | **Speech WER evaluated on 60 speech clips** |

*Accounting Notes:*
- Never report `0.0%` WER for empty references. `WER = (S+D+I)/N` is mathematically undefined when $N=0$.
- Confirmed natural noise controls (`008210` in dev, `011841` in test) produce **0 VAD segments and 0 characters of text leakage**.
- Ambiguous sample `010753` is retained in the test manifest inventory (clip #37), but excluded from confirmed noise controls.

---

## 5. Model Output Quality & Accuracy Breakdown (WP2)

The 60 speech-reference test clips (883 reference syllables, 843 reference compound words, 2,916 non-space characters) were evaluated using exact production checkpoints.

### 5.1. Primary Benchmark Metrics (Corpus-Pooled Edit Distance)

| Track / Model Architecture | Syllable WER (%) | Word-Segmented WER (%) | CER (%) | Substitutions | Deletions | Insertions |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| **S01 — Streaming RNN-T (30M Chunk32)** | **11.66%** | **12.34%** | **7.17%** | 70 | 23 | 10 |
| **S02 — Offline Transducer (150M INT8)** | **4.42%** | **4.51%** | **2.47%** | 19 | 16 | 4 |
| **S06B — Offline Refinement (PhoWhisper Small)** | **2.27%** | **2.25%** | **1.23%** | 11 | 4 | 5 |

### 5.2. Qualitative Error Analysis & Systematic Failure Patterns

1. **Code-Switching & English Loanwords:**
   On Vietnamese speech containing international terms (`code_switching`, 8 clips, 37.51s), S01 exhibits **32.43%** Syl-WER and S02 exhibits **20.27%** Syl-WER. On clip `cs_02_checkin` (`"ANH CẦN CHECK IN TRƯỚC HAI TIẾNG"`), S01 and S02 produce phonetic Vietnamese approximations (`"SÁCH IN"`), whereas S06B outputs the correct spelling `"check-in"`.
2. **Repetition Token Deletion:**
   In conversational speech with hesitations (`rep_03_stutter`, `"TÔI NGHĨ LÀ NGHĨ LÀ NÊN ĐỔI PHƯƠNG ÁN"`), S01's causal beam search prunes the second repeated acoustic phrase (`"TÔI NGHĨ LÀ NÊN ĐỔI PHƯƠNG ÁN"`), whereas S02 and S06B preserve the repetition.
3. **Telephony 8 kHz High-Frequency Attenuation:**
   Audio downsampled to 8 kHz experiences severe attenuation above 3.4 kHz (telephony codec bandpass filter). High-frequency fricatives (`s`, `x`, `ch`, `tr`) suffer higher substitution rates under S01.
4. **Pretrained Dataset Overlap Disclosure:**
   Official model cards on Hugging Face for `hynt/Zipformer-30M-RNNT-Streaming-6000h` and `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` explicitly list FOSD (FPT Open Speech Data) among their constituent training corpora (`PHASE_7B_1_MODEL_CANDIDATE_REGISTRY.md`, lines 73 & 101). While sample-level overlap with the 56 FOSD test clips is unverified, absolute clean-speech WER reflects in-distribution performance.

> **AUDIT DECLARATION:** `HUMAN AUDIO REVIEW — NOT PERFORMED`.

---

## 6. Native Concurrency & Lifecycle Stress Testing (WP3)

Empirical stress testing was conducted with script `verify_native_concurrency_and_stress.py` (executed cleanly in task `task-236`, exit code 0).

### 6.1. S01 Native Multi-Session Concurrency & Locking
In `SherpaZipformerStreamingBackend`, every call to the native C++ `OnlineRecognizer` is protected by `backend._lock = threading.RLock()`:
- `_stream_accept_waveform`, `_stream_input_finished`, `_create_raw_stream`, `_decode_ready_steps`, and `_read_stream_text`.
In addition, each session maintains `session._lock` protecting its internal timeline and resampler.
- **Workload:** 8 concurrent sessions, 80 chunks (8.0s total audio), interleaved across 4 worker threads. Mean accept latency: **25.02 ms**, P95: **123.71 ms**.
- **Bounded Conclusion:** Under the tested workload, zero native crashes, zero segmentation faults, and zero state corruptions were observed.

### 6.2. S02 & S06B Native Mutex Serialization
- `SherpaZipformerOfflineBackend.transcribe()` and `PhoWhisperOfflineBackend.transcribe()` acquire `self._lock` across the entire native call. Concurrent submissions are safely serialized behind mutexes, preventing concurrent C++ execution.
- Evaluated under 6 concurrent requests for S02 (with 1 short-input skip < 100 ms) and 3 concurrent requests for S06B.

### 6.3. Async Offline Scheduler Saturation & Rejection Invariants
To protect system resources against memory exhaustion, `AsyncOfflineScheduler` enforces hard capacity bounds:
$$\text{Total Capacity} = \text{max\_workers} + \text{max\_queue\_size} = 2 + 4 = 6$$
- **Stress Stimulus:** 10 simultaneous transcription jobs submitted to the scheduler.
- **Observed Results:** Exactly **6** admitted (2 running + 4 queued); exactly **4** immediately rejected with `DROPPED_QUEUE_FULL`. Idle drain completed cleanly in < 10.0s.

### 6.4. Coordinator Drop Invariant & S01 Preservation
When an offline S02 job is rejected by the saturated scheduler:
1. The utterance record transitions to `UtteranceState.OFFLINE_DROPPED`.
2. The streaming S01 transcript is immutably preserved as `effective_text` (zero data loss).
3. Attempting to promote an S06B refinement candidate on an `OFFLINE_DROPPED` utterance strictly raises `MissingBaselineError`.

---

## 7. End-to-End Reliability & Failure Handling (WP4)

End-to-end multi-condition audio processing was verified with `verify_e2e_pipeline_and_latency.py` (executed cleanly in task `task-333`, exit code 0).

### 7.1. Evaluated Scenarios & Invariant Outcomes
- **Scenario A (Clean 16k Audio):** S01 and S02 produce identical final transcript: `"CÓ RẤT NHIỀU YẾU TỐ MAY RỦI Ở ĐÂY"`. S06B candidate generated: `"có rất nhiều yếu tố may rủi ở đây."`. Reconciled properly.
- **Scenario B (Multi-Utterance Synthetic Sequence):** Utterance 1 (`"ANH CÓ THỂ GỌI TÔI KHÔNG"`) and Utterance 2 (`"CÓ CỬA HÀNG TIỆN LỢI Ở SÂN BAY KHÔNG"`) segmented by VAD across 1.2s silence gap, finalized independently with exact transcripts and zero cross-utterance bleeding.
- **Scenario C1 (Telephony 8k 10 dB Noise):** VAD over-fragmentation reproduced exactly (6 fragments on 7.3s clip, matching documented DEFECT-B). S02 transcribed all 6 fragments without crashes.
- **Scenario D (Confirmed Noise Controls):** Confirmed controls `008210` (dev) and `011841` (test) produced **0 VAD segments and 0 characters of text leakage**.

### 7.2. Edge Case & Guard Verification
- **Empty Audio:** Emits 0 utterances and cleanly shuts down.
- **Short Segment Guard (< 100 ms):** Skips backend inference, setting `state = OFFLINE_SKIPPED`, and incrementing `short_input_skip_count`.
- **Stale Revision Protection:** Calling `promote_refinement(expected_revision_id="bogus-rev")` strictly raises `StaleRevisionError`.

---

## 8. Latency & Resource Measurements (WP5)

### 8.1. Reconciliation of Burst vs Real-Time 1x Feed Modes
- **Acoustic Window Requirement:** Sherpa-ONNX Zipformer Chunk 32 operates on a **320 ms chunk** with a **130 ms right-context lookahead**, requiring a total acoustic window of **450 ms** before the neural network can emit the first acoustic token.
- **Burst Feed Mode:** 450 ms of acoustic data is ingested in < 10 ms of wall time. The first partial is emitted in **121.1 ms (P50)**.
- **Real-Time 1x Streaming Feed Mode:** The coordinator must physically wait until at least 480–520 ms of wall clock time elapses before the acoustic buffer satisfies the 450 ms window. In our end-to-end real-time test, the first partial emitted at **1.436 seconds** (accounting for initial speech pause + 450 ms lookahead).

### 8.2. RTF & Refinement Latency Reconciliation
- **S01 Streaming (Chunk 32 ONNX):** $\text{RTF} \approx \mathbf{0.06}$ (Processes 1.0s of audio in ~60 ms on 1 CPU thread).
- **S02 Offline (150M INT8 ONNX):** $\text{RTF} \approx \mathbf{0.18}$ (Processes 1.0s of audio in ~180 ms on 2 CPU threads).
- **S06B Refinement (PhoWhisper Small INT8 CT2):**
  - **Offline Segment Mode B1 (Pure Inference):** $\text{RTF}_{\text{med}} = \mathbf{0.6435} \approx \mathbf{0.65}$ (Median segment compute: 2,436 ms on 4 threads; P95: 1.3383).
  - **Windowed Batch Mode B2:** $\text{RTF}_{\text{med}} = \mathbf{1.6963}$, $\text{RTF}_{\text{p95}} = \mathbf{2.5368}$ due to sliding window overlap recomputation.
  - **Exact Completion Delay vs Queue Backlog:**
    * *Zero backlog (1 isolated segment):* $0\text{s wait} + 1.63\text{s infer} = \mathbf{1.63\text{ s}}$.
    * *Moderate backlog (1 queued job):* $1.8\text{--}3.5\text{s wait} + 1.6\text{--}3.2\text{s infer} = \mathbf{3.5\text{--}7.0\text{ s}}$.
    * *Burst saturation (4 queued jobs):* $11.4356\text{s wait} + 2.6286\text{s infer} = \mathbf{14.0642\text{ s}}$ (historical worst-case from Phase 7C.5.3 under 5-job burst limit, compliant with $\le 15.0\text{s}$ async budget).

### 8.3. Process Memory (RSS) Footprint & Stability Qualification
- **Initial Baseline Memory:** **99.24 MB**
- **Peak Operational Memory:** **655.71 MB** (Peak Delta: **556.47 MB**)
- **Post-Cleanup Memory:** **655.71 MB**
> **Memory Stability Qualification:** No memory leak was conclusively established. RSS remained elevated after cleanup, potentially due to allocator retention. Long-duration repeated-cycle memory stability remains unverified.

---

## 9. Known Operational Limitations & Risk Register

1. **Absence of Natural Multi-Speaker Meeting Corpus:** Single-speaker read speech and synthetic controls only. Cross-talk, overlapping speakers, and ambient meeting acoustics remain unverified.
2. **DEFECT-B — Stationary 10 dB Noise VAD Over-Fragmentation:** Telephony 8 kHz audio under 10 dB SNR causes continuous speech to be fragmented into multiple short segments.
3. **Code-Switching Error Rate (32.4% S01, 20.3% S02):** Misrecognition of international loanwords (`logistics`, `check-in`).
4. **S06B CPU Inference Bottleneck:** S06B runs at RTF 0.65 on CPU. Bursts of speech accumulate queue wait (up to 14.06s under 5-job burst). Isolated as an asynchronous, non-blocking background candidate.
5. **Word-Level Alignment Unavailable:** `words=None` contract preserved; reliable word timestamps are not produced.
6. **Commercial Distribution Licensing Restriction:** S01 and S02 carry CC-BY-NC-ND-4.0 licenses prohibiting commercial distribution without specific licensing or model retraining.

---

## 10. Final Release Recommendation & Sign-Off

### 10.1. Release Recommendation
The MIA Multi-Band VAD + Three-Track ASR MVP is formally recommended to **PASS** its pre-release verification gate under status:
$$\mathbf{PASS\ WITH\ DOCUMENTED\ LIMITATIONS}$$

### 10.2. Release Conditions & Next Steps
1. **Source State Tagging:** Before release tagging, the uncommitted working-tree state on branch `feat/vad-ingest-adapter` must be reviewed and cleanly committed to Git.
2. **Scope Limitation:** Approved for single-speaker conversational transcription, audio memo ingestion, and pilot evaluations. Commercial release is blocked pending legal licensing clearance.
3. **Transition to Phase 8:** Integration of downstream Diarization may proceed using the verified VAD handoff contracts.

---
**Report Certified By:**  
*Independent ASR Verification Engineer & Pre-Release QA Auditor*  
*Meeting Intelligence Assistant (MIA) Core Engineering Team*
