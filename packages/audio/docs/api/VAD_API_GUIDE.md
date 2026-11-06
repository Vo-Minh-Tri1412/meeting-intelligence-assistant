# Multi-Band Adaptive VAD — Developer API Reference

**Module:** `VAD` (Voice Activity Detection)  
**Package Paths:** `meeting_audio.vad.pipeline`, `meeting_audio.vad.pipeline.contracts`, `meeting_audio.vad.pipeline.streaming`, `meeting_audio.vad.pipeline.offline`, `meeting_audio.vad.pipeline.noncausal`, `meeting_audio.vad.pipeline.router`, `meeting_audio.vad.pipeline.ingest`, `meeting_audio.vad.pipeline.streaming_handoff`, `meeting_audio.vad.pipeline.asr_contracts`  
**Status:** Feature-Frozen / Gate-Accepted (Phase 7C.5.5)  
**Sample Rates Supported:** 8,000 Hz, 16,000 Hz  

---

## 1. Module Overview & Multi-Band Architecture

The Multi-Band Adaptive Voice Activity Detection (VAD) module is a low-latency, DSP-based speech boundary detector built for acoustic environments with non-stationary background noise. Unlike single-band energy detectors or deep neural networks that require heavy matrix operations, this VAD employs a 4-layer multi-band architecture that executes in near-zero CPU time (< 0.05× RTF).

```
                      +---------------------------------------+
                      | Raw Audio Stream (8 kHz / 16 kHz)    |
                      +---------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| LAYER 1: FeatureExtractor (VAD/feature_extraction.py)                             |
| - STFT Frame Processing (Hop: 5 ms, 8k: n_fft=128, 16k: n_fft=256)                 |
| - 4 Frequency Sub-Bands: [80-300 Hz], [300-1000 Hz], [1000-2000 Hz], [2000-4000 Hz] |
| - Outputs: band_power (4, T) [mean energy/bin], sfm (T,) [Spectral Flatness]     |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| LAYER 2: NoiseEstimator (VAD/noise_estimator.py)                                  |
| - Asymmetric Dual-Speed EMA Floor Tracking with Strong/Weak Update Gating         |
| - Per-Band Startup Warm-up (Median of initial frames; snr_db=0.0 dB, warmup=True) |
| - Stuck-Detector & Controlled Step-Up Recovery Mechanism                          |
| - Outputs: noise_floor (4, T), snr_db (4, T), update_mask, stuck, warmup          |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| LAYER 3: AdaptiveSigmoidScorer (VAD/sigmoid.py)                                   |
| - Scale-Normalized Multi-Band SNR Combination: SNR_norm,j ∈ [0, 1]                |
| - Harmonicity Weighting: (1 - SFM) ∈ [0, 1]                                       |
| - Warm-up Frame Suppression (Forces score to baseline; suppresses false triggers) |
| - Output: frame_scores (T,) ∈ [0.0, 1.0] (uncalibrated speech likelihood)         |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| LAYER 4: VADStateMachine (VAD/state_machine.py)                                   |
| - Temporal Hysteresis: SILENCE -> ONSET -> SPEECH -> HANGOVER -> SILENCE           |
| - Time-to-Frames Conversion via hop_seconds (5 ms)                                |
| - Min-Speech (100 ms) and Min-Silence (100 ms) Enforcement                        |
| - Outputs: Finalized Speech Intervals [start_time_s, end_time_s)                  |
+-----------------------------------------------------------------------------------+
```

### Execution Modes
The module supports three primary execution pipelines via `PipelineMode`:
1. **`PipelineMode.STREAMING` (`VADStreamingSession`)**: Online, chunk-by-chunk causal execution with exact 5 ms frame stepping.
2. **`PipelineMode.OFFLINE` (`VADOfflineRunner`)**: Causal whole-file processing achieving streaming parity under verified benchmark conditions and tested chunk boundaries.
3. **`PipelineMode.OFFLINE_NONCAUSAL` (`VADNonCausalRunner`)**: Bidirectional offline processing that runs forward and reverse noise estimators and fuses their trajectories, eliminating initial warm-up contamination and freeze latency on upward noise steps.

---

## 2. Audio Input Contract

All VAD execution paths strictly enforce the following audio input specification:

| Parameter | Specification | Notes / Validation Rules |
|---|---|---|
| **Channels** | Mono (1-D array) | `waveform.ndim == 1`. Multi-channel arrays raise `ValueError`. |
| **Data Type** | `np.float32` | Normalized floating-point values in `[-1.0, 1.0]`. Integer PCM (`int16`) is accepted and converted only via `VADIngestAdapter`. |
| **Sample Rate** | `8000` or `16000` Hz | Validated by `validate_sample_rate(sr)`. Any other sample rate raises `ValueError`. |
| **Numerical Validity** | Finite real numbers | Must not contain `NaN`, `Inf`, `-Inf`, or complex numbers. Complex inputs raise `ValueError`. |
| **Chunk Size** | Arbitrary length (≥ 0) | Chunks of arbitrary lengths (e.g. 10 ms, 20 ms, 100 ms, or empty `len == 0`) are safely buffered. |

> [!IMPORTANT]
> Audio inputs must be normalized to `[-1.0, 1.0]`. Feeding unscaled 16-bit integer samples (`[-32768, 32767]`) directly to `VADStreamingSession` will saturate the STFT energy bins and cause severe detection errors. Use `VADIngestAdapter` or divide by `32768.0` before passing samples.

---

## 3. Streaming VAD API

Streaming VAD is designed for live microphone streams, WebRTC audio tracks, or continuous server-side pipelines.

### 3.1. `VADStreamingSession`
Low-level stateful orchestrator wrapping Layers 1 through 4.

**Import:**
```python
from meeting_audio.vad.pipeline.streaming import VADStreamingSession
# Or from package root:
from meeting_audio.vad.pipeline import VADStreamingSession
```

**Constructor Signature:**
```python
VADStreamingSession(
    sample_rate: int = 16000,
    noise_config: Optional[NoiseConfig] = None,
    sigmoid_config: Optional[SigmoidConfig] = None,
    state_machine_config: Optional[StateMachineConfig] = None,
    debug: bool = False,
    return_diagnostics: bool = False,
    bands_hz: Sequence[Tuple[float, float]] = DEFAULT_BANDS_HZ,
) -> None
```

**Public Methods:**
- `process_chunk(chunk: np.ndarray, return_diagnostics: Optional[bool] = None) -> VADResult`:  
  Processes an incoming 1-D mono `float32` chunk. Pushes samples through STFT, updates noise floor, evaluates sigmoid scores, and steps the state machine. Returns a `VADResult` containing any speech segments finalized within this chunk.
- `flush(return_diagnostics: Optional[bool] = None) -> VADResult`:  
  Flushes residual audio from the STFT buffer (padding tail frames if needed) and closes any active or pending speech segments in the state machine. Always returns `VADResult.duration_s == 0.0`. Safe to call repeatedly (idempotent).
- `reset() -> None`:  
  Completely resets all 4 internal layers and session counters to start a new independent audio stream without state leakage.

**Properties:**
- `sample_rate -> int`: Configured sample rate (8000 or 16000).
- `hop_seconds -> float`: Frame step in seconds (0.005 s = 5 ms).
- `num_bands -> int`: Number of sub-bands (default 4).
- `total_frames -> int`: Total STFT frames evaluated in current stream.
- `total_samples -> int`: Total input samples accepted in current stream.
- `total_duration_s -> float`: `total_samples / sample_rate`.
- `accumulated_segments -> List[VADSegment]`: All speech segments finalized since session creation or last `reset()`.
- `is_flushed -> bool`: `True` if `flush()` has been called.

**Basic Usage:**
```python
import numpy as np
from meeting_audio.vad.pipeline import VADStreamingSession

session = VADStreamingSession(sample_rate=16000)

# Simulate streaming 100 ms chunks
chunk_size = 1600  # 100 ms @ 16 kHz
for chunk in audio_stream:
    result = session.process_chunk(chunk)
    for segment in result.segments:
        print(f"Finalized speech: {segment.start_time_s:.3f}s -> {segment.end_time_s:.3f}s")

# Flush at End-of-Stream
final_result = session.flush()
for segment in final_result.segments:
    print(f"Tail speech: {segment.start_time_s:.3f}s -> {segment.end_time_s:.3f}s")

# Clean reset for next speaker/session
session.reset()
```

---

### 3.2. `VADIngestAdapter`
Production-grade ingest layer that enforces strict timeline continuity, rejects audio gaps or replayed packets, and converts `int16` PCM to normalized `float32`.

**Import:**
```python
from meeting_audio.vad.pipeline.ingest import VADIngestAdapter, SampleDiscontinuityError, SpeechSpan
```

**Constructor Signature:**
```python
VADIngestAdapter(
    sample_rate: int = 16000,
    session: Optional[VADStreamingSession] = None,
    **session_kwargs: Any,
) -> None
```

**Public Methods:**
- `feed(samples: np.ndarray, first_sample_index: int) -> List[SpeechSpan]`:  
  Feeds audio chunk tagged with its absolute sample offset. Raises `SampleDiscontinuityError` if `first_sample_index != next_sample_index`.
- `flush() -> List[SpeechSpan]`:  
  Closes pending speech at EOF. Does not advance sample timeline.
- `resync(first_sample_index: int) -> List[SpeechSpan]`:  
  Acknowledges an intentional stream discontinuity (e.g., dropped network packet). Flushes pending speech from the old epoch, increments `epoch`, and restarts the timeline at `first_sample_index`.
- `reset() -> None`:  
  Resets adapter and underlying session to sample index 0.

---

### 3.3. `StreamingAudioHandoffBuffer`
Coordinates `VADIngestAdapter` with a bounded sliding waveform buffer. Automatically captures pre-roll and post-roll audio padding (default 80 ms) for each finalized speech span and emits complete `SpeechSegmentAudio` contracts ready for ASR dispatch.

**Import:**
```python
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
# Or from package root:
from meeting_audio.vad.pipeline import StreamingAudioHandoffBuffer
```

**Constructor Signature:**
```python
StreamingAudioHandoffBuffer(
    sample_rate: int = 16000,
    pre_roll_ms: float = 80.0,
    post_roll_ms: float = 80.0,
    adapter: Optional[VADIngestAdapter] = None,
    max_history_seconds: float = 10.0,
    **adapter_kwargs: Any,
) -> None
```

**Public Methods:**
- `feed(samples: np.ndarray, first_sample_index: Optional[int] = None) -> List[SpeechSegmentAudio]`:  
  Feeds incoming audio. Emits `SpeechSegmentAudio` instances as soon as sufficient post-roll audio has been buffered.
- `flush() -> List[SpeechSegmentAudio]`:  
  Flushes residual audio at EOF. Clips post-roll to the exact stream boundary and marks `is_last=True` on the final segment.
- `resync(first_sample_index: int) -> List[SpeechSegmentAudio]`:  
  Handles upstream packet loss; flushes prior epoch and resyncs timeline.
- `reset() -> None`:  
  Clears sliding buffer and resets state.

---

## 4. Offline VAD API

Offline VAD is designed for pre-recorded audio files, batch processing, or non-real-time audio pipelines.

### 4.1. `VADOfflineRunner` (Causal Offline Baseline)
Processes a complete audio waveform using a fresh, hermetic `VADStreamingSession` under the hood. Achieves parity with chunk-wise streaming execution across all empirically verified benchmark conditions and tested chunk sizes (e.g. 10 ms, 20 ms, 100 ms). Note: Parity is bounded by identical configuration and tested chunk boundary alignments rather than a universal unconstrained mathematical guarantee.

**Import:**
```python
from meeting_audio.vad.pipeline.offline import VADOfflineRunner
# Or from package root:
from meeting_audio.vad.pipeline import VADOfflineRunner
```

**Constructor Signature:**
```python
VADOfflineRunner(
    sample_rate: int = 16000,
    noise_config: Optional[NoiseConfig] = None,
    sigmoid_config: Optional[SigmoidConfig] = None,
    state_machine_config: Optional[StateMachineConfig] = None,
    debug: bool = False,
    return_diagnostics: bool = False,
    bands_hz: Sequence[Tuple[float, float]] = DEFAULT_BANDS_HZ,
    causal: bool = True,
) -> None
```

**Public Methods:**
- `process_audio(audio: np.ndarray, sample_rate: Optional[int] = None, return_diagnostics: Optional[bool] = None, causal: Optional[bool] = None) -> VADResult`:  
  Accepts a complete 1-D mono `float32` waveform and returns all finalized speech segments.
- `process_file(audio: np.ndarray, ...) -> VADResult`:  
  Identical alias for `process_audio`.

---

### 4.2. `VADNonCausalRunner` (Non-Causal Bidirectional Fusion)
Leverages full audio context by executing forward and reverse noise estimators and fusing their estimates per-band and per-frame.

**Import:**
```python
from meeting_audio.vad.pipeline.noncausal import VADNonCausalRunner
# Or from package root:
from meeting_audio.vad.pipeline import VADNonCausalRunner
```

**Constructor Signature:**
```python
VADNonCausalRunner(
    sample_rate: int = 16000,
    noise_config: Optional[NoiseConfig] = None,
    sigmoid_config: Optional[SigmoidConfig] = None,
    state_machine_config: Optional[StateMachineConfig] = None,
    debug: bool = False,
    return_diagnostics: bool = False,
    bands_hz: Sequence[Tuple[float, float]] = DEFAULT_BANDS_HZ,
) -> None
```

**Public Methods:**
- `process_audio(audio: np.ndarray, sample_rate: Optional[int] = None, return_diagnostics: Optional[bool] = None) -> VADResult`:  
  Executes bidirectional fusion and returns finalized speech segments.
- `process_file(audio: np.ndarray, ...) -> VADResult`:  
  Identical alias for `process_audio`.

---

### 4.3. `VADPipelineRouter` (Unified Factory)
Stateless factory class providing deterministic construction of the desired VAD pipeline.

**Import:**
```python
from meeting_audio.vad.pipeline.router import VADPipelineRouter
from meeting_audio.vad.pipeline.contracts import PipelineMode
# Or from package root:
from meeting_audio.vad.pipeline import VADPipelineRouter, PipelineMode
```

**Factory Methods:**
```python
# Via static create method:
session = VADPipelineRouter.create(PipelineMode.STREAMING, sample_rate=16000)
runner_causal = VADPipelineRouter.create(PipelineMode.OFFLINE, sample_rate=16000)
runner_noncausal = VADPipelineRouter.create(PipelineMode.OFFLINE_NONCAUSAL, sample_rate=16000)

# Or via direct constructor invocation:
session = VADPipelineRouter(PipelineMode.STREAMING, sample_rate=16000)
```

---

## 5. Output Data Contracts

All pipelines emit standardized, immutable dataclasses.

### 5.1. `VADSegment`
Represents a finalized speech interval.

```python
@dataclass(frozen=True)
class VADSegment:
    start_time_s: float   # Interval start in seconds (inclusive)
    end_time_s: float     # Interval end in seconds (exclusive)
    
    @property
    def duration_s(self) -> float: ...
    def to_tuple(self) -> Tuple[float, float]: ...
```
*Supports tuple unpacking:* `start, end = segment`

---

### 5.2. `VADResult`
Emitted by `process_chunk`, `flush`, and `process_audio`.

```python
@dataclass(frozen=True)
class VADResult:
    segments: List[VADSegment]               # Speech intervals finalized in this call
    num_frames: int                          # STFT frames processed in this call
    duration_s: float                        # Audio duration accepted in this call (0.0 for flush)
    diagnostics: Optional[VADDiagnostics]    # Frame-level metrics if requested
    
    @property
    def speech_duration_s(self) -> float: ... # Sum of segment durations
```

---

### 5.3. `SpeechSegmentAudio`
The official audio handoff contract between VAD and meeting_audio.asr.

```python
@dataclass(frozen=True)
class SpeechSegmentAudio:
    segment_id: int            # Monotonic 0-indexed segment counter
    segment: VADSegment        # Original VAD speech interval
    crop_start_sample: int     # Absolute sample index of crop start
    crop_end_sample: int       # Absolute sample index of crop end
    crop_start_time_s: float   # crop_start_sample / sample_rate
    crop_end_time_s: float     # crop_end_sample / sample_rate
    sample_rate: int           # 8000 or 16000
    waveform: np.ndarray       # Cropped float32 audio with padding
    is_last: bool = False      # True if this is the final segment of the stream
    
    def project_timestamp(self, relative_time_s: float) -> float:
        """Projects ASR crop-relative timestamp to the absolute session timeline."""
        return self.crop_start_time_s + relative_time_s
```

---

## 6. Configuration Reference

### 6.1. `NoiseConfig` (`meeting_audio.vad.noise_estimator`)
Controls Layer 2 noise-floor tracking:
- `alpha_rise: float = 0.001`: Smoothing factor for increasing noise (slow tracking).
- `alpha_fall: float = 0.05`: Smoothing factor for decreasing noise (fast downward tracking).
- `init_frames: int = 20`: Number of startup warm-up frames for median floor calculation (100 ms).
- `floor_min: float = 1e-7`: Minimum allowable linear energy floor (prevents division by zero).
- `snr_noise_db: float = 6.0`: Threshold below which a frame is considered noise candidate.
- `strong_confirm_frames: int = 3`: Consecutive frames below threshold required for fast update.
- `sfm_thresh: float = 0.6`: Spectral flatness threshold for noise detection.

### 6.2. `SigmoidConfig` (`meeting_audio.vad.sigmoid`)
Controls Layer 3 score combination:
- `weights: Tuple[float, ...] = (0.2, 0.3, 0.3, 0.2)`: Weights for the 4 frequency sub-bands.
- `bias: float = -2.0`: Baseline sigmoid intercept.
- `weight_sfm: float = 1.0`: Weight for the harmonicity feature `(1 - SFM)`.

### 6.3. `StateMachineConfig` (`meeting_audio.vad.state_machine`)
Controls Layer 4 temporal hysteresis and smoothing:
- `onset_ms: float = 30.0`: Continuous speech required to transition from ONSET to SPEECH.
- `hangover_ms: float = 150.0`: Silence duration tolerated before closing a speech segment.
- `min_speech_ms: float = 100.0`: Segments shorter than this threshold are discarded.
- `min_silence_ms: float = 100.0`: Minimum silence gap required between distinct speech segments.
- `threshold: float = 0.5`: Sigmoid score threshold for active speech decision.

---

## 7. Error Handling & Edge Cases

1. **Unsupported Sample Rate:**
   Passing sample rates other than `8000` or `16000` raises `ValueError: Unsupported sample_rate=44100. Only sample rates in [8000, 16000] Hz are supported.`
2. **Audio Discontinuity:**
   Feeding non-contiguous chunks to `VADIngestAdapter` raises `SampleDiscontinuityError`:
   - Gap: Audio packets dropped in network transmission. Handled via `adapter.resync(new_index)`.
   - Overlap: Audio chunks replayed. Caller must discard replayed samples.
3. **Non-Finite or Complex Samples:**
   Audio containing `NaN`, `Inf`, or complex numbers raises `ValueError`.
4. **Post-Flush Ingestion:**
   Calling `process_chunk()` on a flushed `VADStreamingSession` without `reset()` raises `RuntimeError`.
5. **Zero-Length Input:**
   Feeding an empty array `np.zeros(0, dtype=np.float32)` returns `VADResult(segments=[], num_frames=0, duration_s=0.0)` safely without error.
