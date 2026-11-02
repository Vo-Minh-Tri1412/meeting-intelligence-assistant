# Three-Track ASR Subsystem — Developer API Reference

**Module:** `ASR` (Automated Speech Recognition)  
**Package Paths:** `ASR`, `meeting_audio.asr.config`, `meeting_audio.asr.coordinator`, `meeting_audio.asr.service`, `meeting_audio.asr.backends.sherpa_streaming`, `meeting_audio.asr.backends.sherpa_offline`, `meeting_audio.asr.backends.pho_whisper`, `meeting_audio.asr.offline_scheduler`, `meeting_audio.asr.refinement`, `meeting_audio.asr.reconciliation`, `meeting_audio.asr.contracts`, `meeting_audio.asr.projector`  
**Status:** Pre-Release Verified / Gate-Accepted (Phase 7C.5.5)  
**Sample Rates Supported:** 16,000 Hz native (8,000 Hz telephony transparently resampled)  

---

## 1. Architecture Overview (Three-Track Strategy)

The ASR subsystem implements a **Three-Track Orchestration Architecture** designed for interactive meeting intelligence. It balances ultra-low latency visual feedback with authoritative transcription accuracy:

```
                            +-----------------------------+
                            | Speech Audio Stream (16 kHz)|
                            +-----------------------------+
                                           |
                    +----------------------+----------------------+
                    |                                             |
                    v (Continuous Chunks)                         v (Finalized VAD Spans)
+----------------------------------------+    +------------------------------------------+
| TRACK 1 (S01): Streaming RNN-T         |    | VAD Audio Handoff Buffer                 |
| - Model: Zipformer 30M Chunk32 FP16    |    | - Captures 80 ms pre/post-roll audio      |
| - Latency: 100 - 320 ms                |    | - Emits SpeechSegmentAudio instances     |
| - Output: StreamingASRPartialResult    |    +------------------------------------------+
| - Role: Immediate Live Visual Preview  |                         |
+----------------------------------------+                         v
                    |                         +------------------------------------------+
                    | (Finalizes on VAD end)  | TRACK 2 (S02): Authoritative Offline     |
                    +------------------------>| - Model: Zipformer 150M Transducer INT8  |
                                              | - Queue: Bounded (2 workers, 4 slots)    |
                                              | - Syllable-WER: 4.42%                    |
                                              | - Role: Canonical Authoritative Baseline |
                                              +------------------------------------------+
                                                                   |
                                                                   v (Auto-Enqueued)
                                              +------------------------------------------+
                                              | TRACK 3 (S06B): Async Refinement         |
                                              | - Model: PhoWhisper Small CTranslate2    |
                                              | - Worker: Single background worker       |
                                              | - Syllable-WER: 2.27%                    |
                                              | - Role: High-Precision Refinement        |
                                              +------------------------------------------+
                                                                   |
                                                                   v
                                              +------------------------------------------+
                                              | Transcript Reconciliation & Promotion    |
                                              | - Sanity evaluation (length, repetition) |
                                              | - Explicit Promotion API                 |
                                              +------------------------------------------+
```

### Measured Benchmark Performance (Gate 7C.5.5 Verified)
- **Track 1 (S01 Streaming):** 11.66% Syllable-WER, 12.34% Word-WER, 7.17% CER.
- **Track 2 (S02 Offline Transducer):** 4.42% Syllable-WER, 4.51% Word-WER, 2.47% CER.
- **Track 3 (S06B PhoWhisper Small):** 2.27% Syllable-WER, 2.25% Word-WER, 1.23% CER.

---

## 2. Audio Input Specifications & Resampling Rules

All native ASR backends in this repository operate strictly at **16,000 Hz mono `float32`**.

| Audio Parameter | Requirement | Automatic Handling |
|---|---|---|
| **Channels** | Mono (1-D array) | Enforced by `validate_waveform_array()`. Multi-channel arrays raise `ValueError`. |
| **Data Type** | `np.float32` in `[-1.0, 1.0]` | Float64 or int16 converted/checked. NaN or Inf raises `ValueError`. |
| **Target Sample Rate** | `16,000` Hz | If input audio is `8,000` Hz: |
| | | - **Streaming (S01):** Processed via `StatefulResampler8kTo16k` (causal polyphase resampling). |
| | | - **Offline (S02/S06B):** Resampled via `resample_waveform_to_16k(audio, 8000)`. |
| **Duration Minimum** | ≥ 100 ms recommended | Segments < 100 ms are protected by short-input guards to prevent C++ native crashes. |

---

## 3. Track 1 — S01 Streaming API

Track 1 provides real-time live preview by streaming audio chunks into Sherpa-ONNX Zipformer RNN-T.

### 3.1. `SherpaZipformerStreamingBackend`
Manages the native ONNX runtime model and creates isolated streaming sessions.

**Import:**
```python
from meeting_audio.asr.backends.sherpa_streaming import SherpaZipformerStreamingBackend, StreamingASRConfig, StreamingChunkProfile
# Or from package root:
from meeting_audio.asr import SherpaZipformerStreamingBackend, StreamingASRConfig, StreamingChunkProfile
```

**Constructor Signature:**
```python
SherpaZipformerStreamingBackend(
    config: Optional[StreamingASRConfig] = None,
    *,
    recognizer_factory: Optional[Callable[..., Any]] = None,
    **config_overrides: Any,
) -> None
```

**Public Methods:**
- `create_session(*, session_id: Optional[str] = None, sample_rate: int = 16000, start_sample: int = 0) -> SherpaZipformerStreamingSession`:  
  Instantiates an isolated, thread-safe streaming session.
- `close() -> None`:  
  Releases native ONNX C++ recognizer resources. Safe to call multiple times.

---

### 3.2. `SherpaZipformerStreamingSession`
Stateful stream session handling chunk ingestion and incremental decoding.

**Public Methods:**
- `accept_audio_chunk(chunk: np.ndarray, *, sample_rate: Optional[int] = None, first_sample_index: Optional[int] = None) -> StreamingASRPartialResult`:  
  Feeds audio chunk (100 ms to 320 ms recommended), runs beam-search decoding, and returns the updated `StreamingASRPartialResult`.
- `get_partial_result() -> StreamingASRPartialResult`:  
  Returns the current partial hypothesis without feeding new audio.
- `finalize() -> StreamingASRFinalResult`:  
  Flushes trailing encoder frames, extracts final endpointed text, and transitions session state to `FINALIZED`.
- `reset(*, sample_rate: Optional[int] = None, start_sample: int = 0) -> None`:  
  Clears the native decoder stream while reusing the underlying model instance.
- `close() -> None`:  
  Closes the native session stream.

**Usage Example:**
```python
from meeting_audio.asr import SherpaZipformerStreamingBackend

backend = SherpaZipformerStreamingBackend()
session = backend.create_session(sample_rate=16000)

for chunk in streaming_audio_chunks:
    partial = session.accept_audio_chunk(chunk)
    if partial.text:
        print(f"\rPreview: {partial.text}", end="", flush=True)

final_res = session.finalize()
print(f"\nFinal Preview: {final_res.text}")

session.close()
backend.close()
```

---

## 4. Track 2 — S02 Authoritative Offline Transducer API

Track 2 processes finalized speech segments (`SpeechSegmentAudio`) emitted by the meeting_audio.vad.

### 4.1. `SherpaZipformerOfflineBackend`
Authoritative non-causal offline transducer (Zipformer 150M INT8).

**Import:**
```python
from meeting_audio.asr.backends.sherpa_offline import SherpaZipformerOfflineBackend, SherpaOfflineConfig
# Or from package root:
from meeting_audio.asr import SherpaZipformerOfflineBackend, SherpaOfflineConfig
```

**Constructor Signature:**
```python
SherpaZipformerOfflineBackend(
    config: Optional[SherpaOfflineConfig] = None,
    *,
    recognizer_factory: Optional[Callable[..., Any]] = None,
    **config_overrides: Any,
) -> None
```

**Public Methods:**
- `transcribe(request: ASRRequest) -> ASRResult`:  
  Runs native offline transcription on a raw waveform. Automatically skips segments under 100 ms, returning empty text safely without native model crashes.
- `close() -> None`:  
  Releases native offline recognizer memory.

---

### 4.2. `ASRTranscriptionService` & `ASRResultProjector`
Wraps an offline backend and automatically maps crop-relative word timestamps to the absolute meeting timeline.

**Import:**
```python
from meeting_audio.asr.service import ASRTranscriptionService
from meeting_audio.asr.projector import ASRResultProjector
# Or from package root:
from meeting_audio.asr import ASRTranscriptionService, ASRResultProjector
```

**Signature:**
```python
service = ASRTranscriptionService(backend=s02_backend, projector=ASRResultProjector())
raw_result, projected_result = service.process_segment(segment_audio)
```

- `raw_result`: `ASRResult` containing timestamps relative to `0.0` (start of the cropped segment audio).
- `projected_result`: `ProjectedASRResult` where all `ProjectedWordResult.start_time` and `end_time` are projected onto the session absolute timeline via:
  $$\text{timestamp}_{\text{session}} = \text{segment\_audio.crop\_start\_time\_s} + \text{timestamp}_{\text{relative}}$$

---

### 4.3. `AsyncOfflineScheduler`
Thread pool manager providing bounded admission and asynchronous execution for S02.

**Import:**
```python
from meeting_audio.asr.offline_scheduler import AsyncOfflineScheduler, OfflineConfig, OfflineState, OfflineSubmissionStatus
```

- Defaults: `max_workers = 2`, `max_queue_size = 4`.
- Under heavy CPU load or queue saturation, excess requests are rejected with `OfflineSubmissionStatus.DROPPED_QUEUE_FULL`, triggering degraded streaming fallback rather than unbounded latency growth.

---

## 5. Track 3 — S06B Async Refinement API

Track 3 executes high-accuracy refinement using PhoWhisper Small CTranslate2 INT8 in the background.

### 5.1. `PhoWhisperOfflineBackend`
High-accuracy transformer backend.

**Import:**
```python
from meeting_audio.asr.backends.pho_whisper import PhoWhisperOfflineBackend, PhoWhisperConfig
# Or from package root:
from meeting_audio.asr import PhoWhisperOfflineBackend, PhoWhisperConfig
```

**Constructor Signature:**
```python
PhoWhisperOfflineBackend(
    config: Optional[PhoWhisperConfig] = None,
    *,
    model_loader: Optional[Callable[..., Any]] = None,
    **config_overrides: Any,
) -> None
```

**Public Methods:**
- `transcribe(request: ASRRequest) -> ASRResult`:  
  Executes Whisper greedy decoding (`beam_size=1`) with Vietnamese language token enforcement.
- `ensure_loaded() -> None`:  
  Pre-warms the CTranslate2 model into memory.
- `close() -> None`:  
  Unloads model weights.

---

### 5.2. `AsyncRefinementScheduler`
Dedicated background scheduler for PhoWhisper (`max_workers=1, max_queue_size=2`). Runs completely decoupled from Track 1 and Track 2, ensuring that expensive transformer decoding never delays live streaming or authoritative baseline delivery.

---

### 5.3. Transcript Reconciliation & Promotion Policy
When S06B produces a candidate transcript, it must pass deterministic sanity rules before replacing the S02 authoritative text.

**Reconciliation Function:**
```python
from meeting_audio.asr.reconciliation import evaluate_refinement_candidate, ReconciliationDecision

eval_result = evaluate_refinement_candidate(
    s02_text=s02_text,
    s06b_text=s06b_text,
    s01_text=s01_text,
    refinement_state=RefinementState.COMPLETED,
    evaluated_at_s=timestamp,
)
```

**Evaluation Rules:**
1. **Length Sanity:** If S06B text length is $< 0.5\times$ or $> 2.0\times$ S02 text length, it is rejected as a hallucination or truncation (`REJECT_SUSPECTED_DELETION` / `REJECT_SUSPECTED_HALLUCINATION`).
2. **Repetition Loop:** If S06B contains 4+ consecutive identical characters or repeated tokens, it is rejected (`REJECT_REPETITION_COLLAPSE`).
3. **Identical Text:** If normalized text matches S02, decision is `NO_OP_IDENTICAL`.
4. **Approval Candidate:** If all checks pass, decision is `RECOMMEND_PROMOTION`.

**Manual or Policy Promotion:**
Promoting a candidate creates an authoritative revision in the coordinator:
```python
coordinator.promote_refinement(
    utterance_id=utt_id,
    expected_revision_id="utt-0-rev-2",
    approval_reason="Verified by operator / reconciliation engine",
)
```

---

## 6. End-to-End Orchestrator: `DualTrackASRCoordinator`

`DualTrackASRCoordinator` integrates VAD Ingestion, S01 Streaming, S02 Offline, and S06B Refinement into a unified meeting session.

### 6.1. Canonical Factory Constructor
The recommended way to instantiate the complete system is via `create_canonical_coordinator()`:

**Import:**
```python
from meeting_audio.asr.config import create_canonical_coordinator, CanonicalASRConfig
# Or from package root:
from meeting_audio.asr import create_canonical_coordinator, CanonicalASRConfig
```

**Usage:**
```python
from meeting_audio.asr import create_canonical_coordinator, TranscriptEvent

def handle_transcript_event(evt: TranscriptEvent):
    if evt.event_type.value == "partial_revision":
        print(f"\r[Track 1 Preview] {evt.text}", end="", flush=True)
    elif evt.event_type.value == "offline_final":
        print(f"\n[Track 2 Final] {evt.timestamp_s:.2f}s: {evt.text}")
    elif evt.event_type.value == "transcript_promoted":
        print(f"\n[Track 3 Refined] {evt.timestamp_s:.2f}s: {evt.text}")

coordinator = create_canonical_coordinator(
    session_id="meeting-2026-11-02",
    event_listener=handle_transcript_event,
    enable_s06b_refinement=True,
)

# Feed audio in 100 ms chunks
for chunk in audio_stream:
    coordinator.feed_audio(chunk)

# Flush at End-of-Session
coordinator.flush()

# Wait for background offline transcription and refinement jobs to complete
coordinator.wait_for_offline(timeout=10.0)
coordinator.wait_for_refinements(timeout=20.0)

# Clean teardown
coordinator.close()
```

---

## 7. Data & Event Contracts

### 7.1. `TranscriptEvent`
Published to `event_listener` on every transcript update.

```python
@dataclass(frozen=True, slots=True)
class TranscriptEvent:
    event_type: TranscriptEventType    # PARTIAL_REVISION, STREAMING_FINAL, OFFLINE_FINAL, 
                                       # REFINEMENT_COMPLETED, TRANSCRIPT_PROMOTED, OFFLINE_DROPPED, ERROR
    utterance_id: int                  # 0-indexed utterance counter
    segment_id: int                    # Corresponding VAD segment ID
    text: str                          # Current text payload
    is_final: bool                     # True for final milestones, False for live partials
    track: str                         # "streaming", "offline", "refinement", or "coordinator"
    timestamp_s: float                 # Session timeline timestamp in seconds
    revision: int = 0                  # Monotonic revision sequence number
    projected_result: Optional[ProjectedASRResult] = None
    partial_result: Optional[StreamingASRPartialResult] = None
    final_result: Optional[StreamingASRFinalResult] = None
    error: Optional[str] = None
    revision_id: Optional[str] = None
```

---

### 7.2. `ProjectedASRResult` & `ProjectedWordResult`
Timeline-projected transcription results.

```python
@dataclass(frozen=True)
class ProjectedWordResult:
    text: str           # Transcribed word / token
    start_s: float      # Absolute session start time in seconds
    end_s: float        # Absolute session end time in seconds
    confidence: float   # Acoustic confidence score

@dataclass(frozen=True)
class ProjectedASRResult:
    segment_id: int
    text: str
    words: Optional[Tuple[ProjectedWordResult, ...]] = None  # Optional word alignment; None if backend does not emit word timestamps
    crop_start_time_s: float     # Absolute crop start on session timeline
    crop_end_time_s: float       # Absolute crop end on session timeline
    language: Optional[str] = None
    backend_name: Optional[str] = None
    speech_start_time_s: Optional[float] = None   # Original VAD speech start
    speech_end_time_s: Optional[float] = None     # Original VAD speech end

    @property
    def has_word_timestamps(self) -> bool:
        """True if word timestamps were produced by the backend."""
        return self.words is not None and len(self.words) > 0 and all(w.start_s is not None for w in self.words)
```

---

## 8. Operational Limitations & Boundary Conditions

1. **CPU Thread Allocation:**
   Production concurrency profile:
   - S01 Streaming: `num_threads = 1`
   - S02 Offline: `num_threads = 2` (2 workers)
   - S06B PhoWhisper: `num_threads = 2` (1 worker)
   Total active threads stay within 4–6 cores, preventing CPU thread starvation on standard 8-core workstations.
2. **Code-Switching & English Loanwords:**
   S01 and S02 are trained on Vietnamese phonetics and frequently approximate English terms (e.g. `"check-in"` -> `"sách in"`). S06B PhoWhisper possesses subword tokenization and correctly transcribes English loanwords.
3. **Telephony 8 kHz Bandwidth Attenuation:**
   Audio sampled at 8 kHz experiences telephony bandpass attenuation above 3.4 kHz. High-frequency consonants (`s`, `x`, `ch`, `tr`) suffer higher error rates on Track 1.
4. **License Notice:**
   Sherpa-ONNX Zipformer models and PhoWhisper checkpoints are distributed under research and non-commercial licenses (`CC-BY-NC-ND-4.0` / academic weights). Commercial deployment requires retraining or explicit model licensing.
