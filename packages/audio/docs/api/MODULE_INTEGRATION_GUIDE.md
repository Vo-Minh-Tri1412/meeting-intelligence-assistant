# VAD & ASR Module Integration Guide

**Modules:** `VAD` & `ASR`  
**Purpose:** Developer Guide for Single-Module and Cross-Module Integration  
**Target Audience:** Audio Engineers, Backend Developers, and System Integrators  

---

## 1. Integration Patterns & Scenarios

Depending on application requirements, the VAD and ASR modules can be deployed independently or combined into a unified streaming transcription pipeline.

```
+-----------------------------------------------------------------------------------+
| SCENARIO 1: VAD-Only Pipeline                                                     |
| Input: Audio Stream -> VADStreamingSession / VADOfflineRunner                      |
| Output: VADResult (speech intervals [start_s, end_s))                             |
| Use-cases: Silence trimming, bandwidth reduction, audio segmentation              |
+-----------------------------------------------------------------------------------+

+-----------------------------------------------------------------------------------+
| SCENARIO 2: ASR-Only Pipeline                                                     |
| Input: Pre-cut Audio Segment -> ASRTranscriptionService (S02 Transducer / S06B)   |
| Output: ProjectedASRResult (transcribed text + word-level timestamps)             |
| Use-cases: Transcribing recorded utterances, voice commands, external endpoints    |
+-----------------------------------------------------------------------------------+

+-----------------------------------------------------------------------------------+
| SCENARIO 3: Continuous VAD + Three-Track ASR Pipeline                             |
| Input: Live Meeting Audio Stream -> DualTrackASRCoordinator                       |
| Output: TranscriptEvents (S01 live preview -> S02 final -> S06B refinement)       |
| Use-cases: Meeting Intelligence Assistant (MIA), live captions, meeting minutes   |
+-----------------------------------------------------------------------------------+
```

---

## 2. Coordinate System & Timestamp Projection Rules

When integrating VAD with ASR, misinterpreting audio coordinates will cause word timestamps to drift or become misaligned with the original audio recording.

### 2.1. The Three Timelines
The system maintains three distinct coordinate spaces:

```
Session Timeline: 0.0s ----------------------- [t_session] ----------------------> (Meeting Clock)
                                 |                                    |
                                 v (Crop Start: e.g. 1.920s)          v (Crop End: e.g. 4.680s)
ASR Cropped Audio:               [0.0s ------------------- t_rel ---- 2.760s]
                                 |      |                      |      |
                                 |<80ms>|<- Speech Segment --->|<80ms>|
                                        |                      |
VAD Speech Interval:                    [2.000s -------------- 4.600s]
```

1. **Session Absolute Timeline ($t_{\text{session}}$):**  
   The monotonic meeting clock starting at $t=0.0\text{ s}$ when audio capture begins. All exported transcripts, subtitles, and downstream speaker diarization annotations are referenced to this timeline.
2. **VAD Speech Interval ($[\text{start\_time\_s}, \text{end\_time\_s})$):**  
   The pure acoustic speech interval detected by the VAD state machine (e.g. $[2.000, 4.600)\text{ s}$).
3. **ASR Cropped Timeline ($t_{\text{relative}}$):**  
   The local time coordinate within the audio array handed to the ASR model, starting at $0.0\text{ s}$.

### 2.2. The Padding Offset & Timestamp Projection Equation
To prevent clipping the first and last phonemes of speech, `StreamingAudioHandoffBuffer` applies an **80 ms pre-roll** and **80 ms post-roll** audio margin:
$$\text{crop\_start\_time\_s} = \max\left(0.0,\; \text{segment.start\_time\_s} - 0.080\right)$$
$$\text{crop\_end\_time\_s} = \min\left(\text{session\_duration},\; \text{segment.end\_time\_s} + 0.080\right)$$

Because the cropped audio starts *before* the VAD speech start, **`segment.start_time_s` is NEVER the time origin of the ASR waveform**.

**The Projection Formula:**
Every relative word or segment timestamp $t_{\text{relative}} \in [0.0, \text{duration\_s}]$ emitted by an ASR backend must be mapped to the session timeline using:
$$t_{\text{session}} = \text{crop\_start\_time\_s} + t_{\text{relative}}$$

In Python, this is executed automatically by `SpeechSegmentAudio.project_timestamp()` or `ASRResultProjector`:
```python
# Automatic projection via ASRResultProjector:
raw_result, projected_result = service.process_segment(segment_audio)

for word in projected_result.words:
    print(f"Word '{word.word}' at absolute session time: {word.start_time:.3f}s -> {word.end_time:.3f}s")
```

### 2.3. Sample Rate Invariance
- VAD supports 8,000 Hz and 16,000 Hz.
- ASR backends require 16,000 Hz.
- When 8 kHz audio is fed to `DualTrackASRCoordinator`, it is transparently resampled to 16 kHz. Because time is defined in seconds ($t = \text{sample\_index} / f_s$), **the absolute timestamp $t_{\text{session}}$ is strictly invariant to sample rate conversion**.

---

## 3. Component Ownership & Lifecycle Management

Proper resource cleanup is critical to prevent C++ native memory leaks from ONNX Runtime and CTranslate2.

### 3.1. Ownership Hierarchy
When using the high-level coordinator, ownership flows hierarchically:

```
DualTrackASRCoordinator (Top-Level Owner)
  ├── StreamingAudioHandoffBuffer
  │     └── VADIngestAdapter
  │           └── VADStreamingSession (Layers 1-4)
  ├── SherpaZipformerStreamingBackend (Native C++ ONNX)
  ├── AsyncOfflineScheduler (ThreadPoolExecutor, 2 workers)
  │     └── ASRTranscriptionService
  │           └── SherpaZipformerOfflineBackend (Native C++ ONNX)
  └── AsyncRefinementScheduler (ThreadPoolExecutor, 1 worker)
        └── ASRTranscriptionService
              └── PhoWhisperOfflineBackend (Native CTranslate2)
```

### 3.2. Lifecycle Best Practices
1. **Instantiation:** Use `create_canonical_coordinator()` to instantiate all components with gate-accepted thread allocations and queue sizes.
2. **Audio Ingestion:** Feed audio chunks sequentially via `coordinator.feed_audio(chunk)`.
3. **End-of-Stream:**
   - Call `coordinator.flush()` to close pending VAD segments and finalize active streaming sessions.
   - Call `coordinator.wait_for_offline(timeout=10.0)` to allow background S02 jobs to finish.
   - Call `coordinator.wait_for_refinements(timeout=20.0)` to allow S06B jobs to finish.
4. **Teardown:** Always call `coordinator.close()` in a `finally` block or context manager. This stops all background worker threads, drains pending queues, and frees native C++ model handles.

```python
coordinator = create_canonical_coordinator()
try:
    for chunk in audio_stream:
        coordinator.feed_audio(chunk)
    coordinator.flush()
    coordinator.wait_for_offline(timeout=10.0)
    coordinator.wait_for_refinements(timeout=20.0)
finally:
    coordinator.close()
```

---

## 4. Concurrency & Threading Model

The subsystem uses a non-blocking, multi-threaded design:

| Component | Concurrency Model | Native Lock / Protection |
|---|---|---|
| **VAD Engine** | Single-threaded synchronous execution (< 0.05× RTF) | Managed inside coordinator `_lock` (`threading.RLock`). |
| **S01 Streaming** | Synchronous chunk step (~3 ms per 100 ms chunk) | Isolated per-session stream handle. |
| **S02 Offline** | Bounded multi-worker pool (`max_workers=2`) | S02 model instance protected by internal lock. |
| **S06B Refinement** | Bounded single-worker pool (`max_workers=1`) | CTranslate2 inference executes in separate worker thread. |
| **Coordinator State** | Thread-safe state transitions | Protected by `self._lock` (`RLock`) on all state modifications. |

---

## 5. Error Handling & Edge Cases

### 5.1. Audio Timeline Discontinuity (`SampleDiscontinuityError`)
In live network streaming (e.g. WebRTC or WebSocket), packets may arrive out of order or be dropped.

```python
from meeting_audio.vad.pipeline.ingest import SampleDiscontinuityError

try:
    coordinator.feed_audio(chunk, first_sample_index=packet_sample_idx)
except SampleDiscontinuityError as err:
    if err.kind == "gap":
        print(f"Network drop detected: {err}. Resyncing...")
        coordinator.resync(packet_sample_idx)
        coordinator.feed_audio(chunk, first_sample_index=packet_sample_idx)
    elif err.kind == "overlap":
        print("Duplicate packet received; skipping.")
```

### 5.2. Ultra-Short Segments (< 100 ms)
When coughing, microphone clicks, or impulsive noises trigger a brief VAD pulse (< 100 ms), feeding this directly to a transducer model could cause C++ shape errors.
- **Handling:** `SherpaZipformerOfflineBackend` automatically intercepts requests shorter than `DEFAULT_OFFLINE_MIN_DURATION_S` (0.10 s), skips native model execution, and returns empty text (`""`).
- **Coordinator State:** The utterance state transitions to `UtteranceState.OFFLINE_SKIPPED` without error.

### 5.3. Bounded Queue Saturation (`DROPPED_QUEUE_FULL`)
If speaker pace is exceptionally fast or system CPU is throttled, offline transcription requests may accumulate.
- To prevent unbounded latency and memory growth, `AsyncOfflineScheduler` enforces `max_queue_size = 4`.
- If full, new jobs are rejected with `DROPPED_QUEUE_FULL`.
- The coordinator marks the utterance as `UtteranceState.OFFLINE_DROPPED` and preserves the Track 1 streaming transcript as the permanent fallback.

---

## 6. Complete Runnable Integration Example

The following script demonstrates full integration: feeding live streaming audio, processing real-time callbacks, awaiting async refinement, and cleaning up resources.

```python
import time
import numpy as np
from meeting_audio.asr.config import create_canonical_coordinator
from meeting_audio.asr.coordinator import TranscriptEvent, TranscriptEventType

def on_event(evt: TranscriptEvent):
    """Callback for all real-time transcript updates."""
    if evt.event_type == TranscriptEventType.PARTIAL_REVISION:
        print(f"\r[Live Preview] {evt.text}", end="", flush=True)
    elif evt.event_type == TranscriptEventType.OFFLINE_FINAL:
        print(f"\n[Authoritative S02] {evt.timestamp_s:.2f}s: {evt.text}")
    elif evt.event_type == TranscriptEventType.REFINEMENT_COMPLETED:
        print(f"\n[S06B Candidate] {evt.timestamp_s:.2f}s: {evt.text}")
    elif evt.event_type == TranscriptEventType.TRANSCRIPT_PROMOTED:
        print(f"\n[Authoritative S06B Promoted] {evt.timestamp_s:.2f}s: {evt.text}")

def run_pipeline():
    # 1. Initialize Canonical Coordinator
    coordinator = create_canonical_coordinator(
        session_id="integration-demo-01",
        event_listener=on_event,
        enable_s06b_refinement=True,
    )

    try:
        # 2. Simulate streaming 100 ms audio chunks (1,600 samples @ 16 kHz)
        sample_rate = 16000
        chunk_samples = 1600
        
        # 5 seconds total: 1s silence, 3s synthetic tone (speech proxy), 1s silence
        t = np.linspace(0, 5, 5 * sample_rate, dtype=np.float32)
        waveform = np.zeros_like(t)
        waveform[1 * sample_rate : 4 * sample_rate] = 0.2 * np.sin(2 * np.pi * 300 * t[1 * sample_rate : 4 * sample_rate])

        for start_idx in range(0, len(waveform), chunk_samples):
            chunk = waveform[start_idx : start_idx + chunk_samples]
            coordinator.feed_audio(chunk)
            time.sleep(0.05)  # Simulate real-time pace

        # 3. Finalize stream at End-of-Audio
        coordinator.flush()

        # 4. Wait for background workers to complete
        coordinator.wait_for_offline(timeout=5.0)
        coordinator.wait_for_refinements(timeout=10.0)

        # 5. Review final session utterances
        utterances = coordinator.get_all_utterances()
        print(f"\nSession completed with {len(utterances)} utterance(s).")
        for utt in utterances:
            print(f"Utterance {utt.utterance_id}: state={utt.state.value}, text='{utt.effective_text}'")

    finally:
        # 6. Teardown and release native memory
        coordinator.close()

if __name__ == "__main__":
    run_pipeline()
```
