# ASR MVP OPERATIONS RUNBOOK

**System:** Meeting Intelligence Assistant (MIA) — Three-Track Speech Recognition Engine  
**Release:** MVP Phase 7C.5.4.4  
**Date:** 2026-11-01  
**Target Environment:** Windows x64 / Python 3.12.15 (`ASR_Benchmark/.venv`)  
**Status:** Authoritative Operational Guide  

---

## 1. System Overview & Architecture

The Meeting Intelligence Assistant (MIA) ASR engine processes continuous, multi-speaker meeting audio using a synchronized three-track hybrid architecture coupled with an autonomous Multi-Band Voice Activity Detector (VAD).

```
Continuous Audio Stream (100 ms chunks, 16 kHz / 8 kHz)
       |
       +---> [ Multi-Band VAD Engine ]
       |         |
       |         | (Speech Boundaries & Handoff)
       |         v
       |     [ SpeechSegmentAudio ]
       |         |
       |         +------------------------+
       |         |                        |
       v         v (Bounded Queue: 2+4)   v (Bounded Queue: 1+2)
+-------------+  +--------------------+  +----------------------+
| Track 1     |  | Track 2            |  | Track 3              |
| S01 Stream  |  | S02 Offline        |  | S06B Async Refine    |
| Zipformer   |  | Zipformer 150M     |  | PhoWhisper SMALL     |
| 30M RNN-T   |  | INT8 ONNX          |  | CTranslate2 INT8     |
+-------------+  +--------------------+  +----------------------+
       |                 |                        |
       v                 v                        v
  Live Streaming    Authoritative            Asynchronous
  Partials/Finals   Segment Transcript       Candidate
       |                 |                        |
       +-----------------+                        |
                |                                 v
                v                     [ Reconciliation Engine ]
        Effective Transcript                      |
                ^                                 | (Promotion Check)
                |                                 v
                +------------------- [ Explicit Approval Gate ]
```

### Track Roles & Invariants:
1. **Track 1 (S01 Streaming):**
   - **Model:** `hynt/Zipformer-30M-RNNT-Streaming-6000h` (Chunk 32, FP16 ONNX).
   - **Purpose:** Immediate, low-latency partial transcripts emitted live during continuous speech.
   - **Audio Source:** Fed directly and continuously from coordinator audio ingestion.
2. **Track 2 (S02 Offline Ground Truth):**
   - **Model:** `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` (INT8 ONNX).
   - **Purpose:** High-accuracy offline transcription of finalized speech segments.
   - **Audio Source:** Bound to discrete `SpeechSegmentAudio` finalized by Multi-Band meeting_audio.vad.
   - **Invariant:** Authoritatively supersedes Track 1 in `effective_text`. Mandatory baseline for Track 3 promotion.
3. **Track 3 (S06B Asynchronous Refinement):**
   - **Model:** `vinai/PhoWhisper-small` (CTranslate2 INT8).
   - **Purpose:** High-accuracy linguistic reference and async refinement.
   - **Audio Source:** Bound to discrete `SpeechSegmentAudio`.
   - **Invariant:** Runs entirely asynchronously. **NEVER** mutates or overwrites `effective_text` automatically; requires explicit gate promotion validated against S02 baseline.
4. **Multi-Band VAD:**
   - 4-band acoustic energy and Spectral Flatness Measure (SFM).
   - Digital-silence-aware NoiseEstimator initialization (Layer 2 bootstrap).
   - Hysteresis state machine (Layer 4) with 150 ms hangover and 100 ms minimum silence.

---

## 2. Operating Environment & Model Artifacts

### 2.1 Designated Python Runtime
All production execution must run inside the Python 3.12 virtual environment:
- **Interpreter:** `ASR_Benchmark/.venv/Scripts/python.exe` (Python 3.12.15).
- **Core Dependencies:**
  - `sherpa-onnx == 2.0.1`
  - `ctranslate2 == 4.8.4`
  - `faster-whisper == 1.2.1`
  - `onnxruntime == 1.31.1`
  - `scipy == 1.17.1`
  - `numpy == 2.5.4`
  - `soundfile == 0.13.1`

> [!WARNING]
> Do not invoke `python` directly from standard PowerShell on Windows, as the Windows Store execution alias can trigger `Program 'python.exe' failed to run`. Always invoke `ASR_Benchmark\.venv\Scripts\python.exe` or `py -m ...`.

### 2.2 Model Filesystem Layout & Checksums
All model weights must reside in `ASR_Benchmark/Models/`:

| Track | Model Directory | Critical Files | Format / Precision |
| :--- | :--- | :--- | :--- |
| **S01** | `ASR_Benchmark/Models/S01_Zipformer_30M/streaming/` | `encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx`<br>`decoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx`<br>`joiner-epoch-31-avg-11-chunk-32-left-128.fp16.onnx`<br>`config.json` (plain tokens) | ONNX FP16 |
| **S02** | `ASR_Benchmark/Models/S02_Zipformer_150M/` | `encoder-epoch-11-avg-2.int8.onnx`<br>`decoder-epoch-11-avg-2.int8.onnx`<br>`joiner-epoch-11-avg-2.int8.onnx`<br>`config.json` (plain tokens) | ONNX INT8 |
| **S06B** | `ASR_Benchmark/Models/S06_PhoWhisper/S06B_SMALL/ct2_int8/` | `model.bin`<br>`config.json`<br>`vocabulary.json` | CTranslate2 INT8 |

---

## 3. Production Configuration (`CanonicalASRConfig`)

The engine provides a centralized, immutable configuration object: `meeting_audio.asr.config.CanonicalASRConfig`.

```python
from meeting_audio.asr import CanonicalASRConfig, create_canonical_coordinator

# Default canonical configuration (16 kHz meeting audio)
config = CanonicalASRConfig()
```

### Canonical Production Defaults Table:

| Component | Parameter | Production Default | Rationale |
| :--- | :--- | :--- | :--- |
| **Global** | `sample_rate` | `16000` | Native ASR model sample rate (8 kHz telephony resampled internally via polyphase). |
| **Ingestion** | `streaming_chunk_ms` | `100.0` | 100 ms audio packets (1,600 samples at 16k, 800 samples at 8k). |
| **S01 Streaming** | `profile` | `CHUNK32` (320 ms chunk) | Optimal balance of CPU footprint and emission stability. |
| | `num_threads` | `1` | Minimizes thread contention during streaming background decode. |
| | `blank_penalty` | `0.0` | Baseline blank penalty verified in 7C.5.2/7C.5.4. |
| **S02 Offline** | `model_variant` | `S02_OFF_INT8_T4` | 150M transducer with proven RTF ~0.035-0.140. |
| | `num_threads` | `2` | 2 intra-op threads per segment decode. |
| | `max_workers` | `2` | Up to 2 concurrent S02 segment transcriptions. |
| | `max_queue_size` | `4` | Bounded buffer capacity (total capacity = 2 + 4 = 6 requests). |
| **S06B Refinement** | `compute_type` | `int8` | VinAI PhoWhisper Small INT8 on CPU. |
| | `num_threads` | `2` | 2 threads for CTranslate2 generator. |
| | `max_workers` | `1` | Strict single-worker isolation to prevent CPU starvation. |
| | `max_queue_size` | `2` | Strict capacity bound (total capacity = 1 + 2 = 3 requests). |
| **VAD Engine** | `hangover_ms` | `150.0` | Retained production default; prevents +636 ms clean speech tail blowup. |
| | `min_silence_ms` | `100.0` | Standard inter-phrase boundary pause threshold. |

---

## 4. Operational Lifecycle Guide

### 4.1 Instantiating the Coordinator
Always instantiate the engine via `create_canonical_coordinator`:

```python
from meeting_audio.asr import create_canonical_coordinator, TranscriptEvent

def handle_transcript_event(event: TranscriptEvent) -> None:
    print(f"[{event.event_type.value}] Utt #{event.utterance_id}: {event.text}")

coord = create_canonical_coordinator(
    session_id="meeting_session_001",
    event_listener=handle_transcript_event,
    enable_s06b_refinement=True, # Set False for dual-track only
)
```

### 4.2 Ingesting Audio Chunks
Audio must be fed sequentially as 1D contiguous `float32` arrays in `[-1.0, 1.0]`:

```python
# Ingest 100 ms chunk
events = coord.feed_audio(chunk_f32, first_sample_index=sample_offset)
```

### 4.3 Meeting Conclusion & Graceful Draining
At the end of an audio stream or meeting session:

```python
# 1. Flush any pending Lookahead audio and unclosed VAD segments
coord.flush()

# 2. Wait for any in-flight S02 offline transcriptions to complete (e.g. 5 sec timeout)
coord.wait_for_offline(timeout=5.0)

# 3. Wait for any in-flight S06B refinement jobs (optional, e.g. 15 sec timeout)
coord.wait_for_refinements(timeout=15.0)

# 4. Clean idempotent shutdown
coord.close()
```

---

## 5. Telemetry & Event Reference

The coordinator emits strongly typed `TranscriptEvent` notifications to `event_listener`:

| `TranscriptEventType` | Description |
| :--- | :--- |
| `PARTIAL_REVISION` | Track 1 streaming partial updated during ongoing speech. |
| `STREAMING_FINAL` | Track 1 finalized at VAD speech segment offset. |
| `OFFLINE_FINAL` | Track 2 (S02) finished; authoritatively supersedes `effective_text`. |
| `OFFLINE_DROPPED` | Track 2 queue saturated; Track 1 preserved as provisional fallback. |
| `OFFLINE_FAILED` | Track 2 inference threw exception; Track 1 preserved as degraded fallback. |
| `REFINEMENT_COMPLETED` | Track 3 (S06B) candidate ready for review (does NOT alter effective text). |
| `REFINEMENT_DROPPED` | Track 3 queue saturated; refinement skipped. |
| `RECONCILIATION_EVALUATED` | Reconciler scored S06B vs S02 baseline (`REVIEW_REQUIRED`, `REJECTED`, etc.). |
| `TRANSCRIPT_PROMOTED` | S06B text explicitly promoted to `effective_text` upon verified approval. |

---

## 6. Performance Envelope & Latency Profile

Measured benchmarks on reference production hardware (AMD/Intel x64 CPU):

| Metric | Measured Value | Operational SLA Target | Status |
| :--- | :--- | :--- | :--- |
| **Ingestion Overhead per 100 ms chunk** | Mean: 7.05 ms (16k) / 8.46 ms (8k)<br>P95: < 42.0 ms | < 50.0 ms | **PASS** |
| **VAD Compute Overhead per 100 ms chunk** | Mean: 1.94 ms (16k) / 2.30 ms (8k)<br>P95: < 3.8 ms | < 10.0 ms | **PASS** |
| **S01 Decode Step Duration** | Mean: 33.3 ms (16k) / 37.6 ms (8k)<br>P95: < 43.0 ms | < 60.0 ms | **PASS** |
| **S01 First Partial Latency (Burst feed)** | 104.6 ms – 108.1 ms | < 500 ms | **PASS** |
| **S01 First Partial Latency (Real-time stream)** | 480 ms – 520 ms acoustic window | ~500 ms | **CONDITIONALLY MET** |
| **S01 Finalize Duration** | 34.3 ms – 39.9 ms | < 100 ms | **PASS** |
| **S02 Offline RTF** | 0.035 – 0.140 | < 0.250 | **PASS** |
| **S06B PhoWhisper RTF** | 1.350 – 6.200 | Asynchronous (No SLA) | **ASYNC ONLY** |

> [!NOTE]
> **S01 First Partial SLA Nuance:**  
> The Zipformer Chunk 32 streaming model architecture requires a 320 ms chunk plus 130 ms future acoustic lookahead before computing the first frame (450 ms acoustic window). When audio arrives at 1x real-time, the model mathematically cannot emit a partial until at least 450 ms of speech has been spoken, resulting in a first-partial acoustic latency of 480–520 ms. In burst feed (e.g. pre-buffered audio), emission occurs within 105–108 ms.

---

## 7. Known Operational Limits & Failure Modes

### 7.1 DEFECT-B: Stationary Noise Fragmentation (10 dB SNR)
- **Symptom:** On audio with stationary background noise at 10 dB SNR, speech phrases with natural pauses may fragment into 4–6 short segments instead of 2–3 sentences.
- **Root Cause:** Signal processing boundary in Multi-Band VAD hysteresis.
- **Operational Decision:** Retain `hangover_ms=150.0` and `min_silence_ms=100.0`. Parameter sweeps proved that increasing hangover to 250 ms / min_silence to 200 ms reduces noisy fragmentation but inflates clean-speech segment tails by **+636 ms**, introducing unacceptable latency for meeting transcription.
- **Mitigation:** Rely on S01 continuous streaming transcript (which does not fragment) and use downstream text re-segmentation if needed.

### 7.2 S02 Bounded Queue Saturation (`OFFLINE_DROPPED`)
- **Symptom:** Utterance enters state `UtteranceState.OFFLINE_DROPPED`.
- **Behavior:**
  1. The S01 streaming final snapshot is safely preserved in `effective_text`.
  2. The system dispatches `TranscriptEventType.OFFLINE_DROPPED`.
  3. Track 3 refinement promotion is **strictly forbidden** (`MissingBaselineError`) to protect transcript integrity.
- **Action:** No service restart required; queue self-drains as workers complete pending segments.

### 7.3 Unvoiced Speech Acoustic Onset
- **Symptom:** First partial text emits later for unvoiced fricative onsets (/s/, /x/, /f/) than for loud voiced vowels (/a/, /o/).
- **Behavior:** Conforms to natural acoustic physics; the Zipformer transducer decoder waits for phonetic subword confidence before emitting tokens.

### 7.4 Thread & Memory Resource Limits
- Do NOT increase `refinement_max_workers` beyond 1 on CPU deployments. PhoWhisper INT8 is compute-heavy and will cause core saturation and audio ingestion jitter if allowed to run multi-threaded concurrently.
