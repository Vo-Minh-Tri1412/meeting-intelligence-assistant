# VAD & ASR Public API Gaps and Recommendations

> Historical audit before package normalization. Packaging, the VAD facade and lifecycle
> handling have since changed. Use the [current runbook](../RUNBOOK.md) for current behavior.

**Phase:** 7C.6 — Developer Experience Audit  
**Scope:** Architectural analysis of existing public interfaces in `VAD/` and `ASR/`  
**Constraint:** Zero production code modifications in Phase 7C.6; recommendations are proposed for future milestones.  

---

## 1. Executive Summary

This document evaluates the developer experience (DX) and public interface ergonomics of the current VAD and ASR subsystems. While both modules demonstrate rigorous mathematical parity and robust test coverage (514 passed tests), several interface asymmetries, import fragmentation points, and usability gaps were identified during developer documentation and runnable example verification.

---

## 2. Identified API Gaps & Usability Weaknesses

### Gap 1: Missing Top-Level Package Facade in `VAD/`
- **Current State:**  
  The root directory `VAD/` does not contain an `__init__.py` file. Callers must import from deep submodules:
  ```python
  # Current required imports:
  from meeting_audio.vad.pipeline.streaming import VADStreamingSession
  from meeting_audio.vad.pipeline.offline import VADOfflineRunner
  from meeting_audio.vad.pipeline.contracts import VADSegment, VADResult
  from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
  from meeting_audio.vad.feature_extraction import FeatureExtractor
  ```
  While `VAD/pipeline/__init__.py` re-exports pipeline contracts and runners, developers naturally attempt `import VAD` and encounter `ModuleNotFoundError` or empty namespace package behavior.
- **Impact:** Increased cognitive load, brittle imports in external scripts, and discoverability friction.
- **Recommendation (Future Phase):** Create `VAD/__init__.py` exporting primary public symbols:
  ```python
  # Proposed VAD/__init__.py
  from meeting_audio.vad.pipeline.contracts import PipelineMode, VADDiagnostics, VADResult, VADSegment, validate_sample_rate
  from meeting_audio.vad.pipeline.streaming import VADStreamingSession
  from meeting_audio.vad.pipeline.offline import VADOfflineRunner
  from meeting_audio.vad.pipeline.noncausal import VADNonCausalRunner
  from meeting_audio.vad.pipeline.router import VADPipelineRouter
  from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
  from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio
  from meeting_audio.vad.pipeline.ingest import VADIngestAdapter, SampleDiscontinuityError
  ```

---

### Gap 2: Semantic Misnomer in `DualTrackASRCoordinator`
- **Current State:**  
  The coordinator class is named `DualTrackASRCoordinator`, yet it coordinates a **Three-Track Architecture** (S01 Streaming, S02 Authoritative Transducer, and S06B PhoWhisper Refinement). The class was originally designed for two tracks in Phase 7C.3 and was subsequently extended in Phase 7C.4 to support Track 3 via `refinement_service` and `_refinement_scheduler`.
- **Impact:** Misleading class naming for new developers reading architecture documentation versus code.
- **Recommendation (Future Phase):** Provide a top-level type alias in `ASR/__init__.py` and `ASR/coordinator.py`:
  ```python
  ThreeTrackASRCoordinator = DualTrackASRCoordinator
  ```
  This preserves 100% backward compatibility for existing code while providing semantic clarity for new integrations.

---

### Gap 3: Misleading Parameter Name in `process_file()`
- **Current State:**  
  `VADOfflineRunner` and `VADNonCausalRunner` provide two methods: `process_audio(audio: np.ndarray)` and `process_file(audio: np.ndarray)`. Despite the name `process_file`, the method accepts an in-memory `numpy.ndarray` waveform, **not** a file path string or `Path` object.
  ```python
  # Developer expectation:
  runner.process_file("meeting.wav")  # Raises TypeError / ValueError!
  
  # Actual required usage:
  audio, sr = soundfile.read("meeting.wav")
  runner.process_file(audio)
  ```
- **Impact:** Frequent runtime `TypeError` for external developers expecting file I/O.
- **Recommendation (Future Phase):** Either overload `process_file()` using `pathlib.Path | str` to automatically load the audio file via `soundfile`, or deprecate `process_file` in favor of `process_audio`.

---

### Gap 4: Asymmetric Context Manager Support Across VAD and ASR Components
- **Current State:**  
  The core ASR backends (`SherpaZipformerStreamingBackend`, `SherpaZipformerStreamingSession`, `SherpaZipformerOfflineBackend`, `PhoWhisperOfflineBackend`) and `DualTrackASRCoordinator` properly implement Python's context manager protocol (`__enter__` and `__exit__`), enabling safe `with ... as ...:` usage.
  However, VAD pipeline sessions (`VADStreamingSession`, `VADOfflineRunner`, `VADNonCausalRunner`), `StreamingAudioHandoffBuffer`, and standalone schedulers (`AsyncOfflineScheduler`, `AsyncRefinementScheduler`) do not implement context managers.
- **Impact:** Interface asymmetry where developers can manage ASR backends with `with` blocks but must manually invoke `reset()` or `shutdown()` on VAD streaming sessions and schedulers.
- **Recommendation (Future Phase):** Implement `__enter__` and `__exit__` on `VADStreamingSession`, `StreamingAudioHandoffBuffer`, `AsyncOfflineScheduler`, and `AsyncRefinementScheduler` for complete subsystem-wide symmetry:
  ```python
  def __enter__(self) -> Self:
      return self
      
  def __exit__(self, exc_type, exc_val, exc_tb) -> None:
      self.shutdown()  # or self.reset()
  ```

---

### Gap 5: Configuration Import Fragmentation
- **Current State:**  
  While `CanonicalASRConfig` provides verified defaults, creating a custom configuration requires importing 6 different configuration dataclasses across 5 separate module paths:
  - `StreamingASRConfig` from `meeting_audio.asr.streaming_contracts`
  - `SherpaOfflineConfig` from `meeting_audio.asr.backends.sherpa_offline`
  - `OfflineConfig` from `meeting_audio.asr.offline_scheduler`
  - `PhoWhisperConfig` from `meeting_audio.asr.backends.pho_whisper`
  - `RefinementConfig` from `meeting_audio.asr.refinement`
  - `StateMachineConfig` from `meeting_audio.vad.state_machine`
- **Impact:** Cluttered imports and high configuration overhead for developers wanting to adjust a single threshold (e.g. changing `hangover_ms`).
- **Recommendation (Future Phase):** Re-export all configuration dataclasses at the top-level `meeting_audio.asr.config` module, or provide a fluent builder pattern:
  ```python
  # Proposed:
  config = CanonicalASRConfig.builder().with_hangover(200.0).with_s02_threads(4).build()
  ```

---

### Gap 6: Lack of Automatic Audio Format Ingestion in `DualTrackASRCoordinator`
- **Current State:**  
  `DualTrackASRCoordinator.feed_audio()` expects normalized `float32` numpy arrays. If an application receives raw 16-bit PCM bytes from a WebSocket or microphone stream, the developer must manually convert `bytes -> np.int16 -> np.float32 / 32768.0`. Note that `VADIngestAdapter` does support `int16` numpy arrays, but the top-level coordinator wraps `StreamingAudioHandoffBuffer`, which internally calls `_as_normalized_float32()`, rejecting raw `int16` unless pre-converted.
- **Impact:** Repetitive audio normalization boilerplate across user applications.
- **Recommendation (Future Phase):** Update `_as_normalized_float32()` across the coordinator to automatically accept `int16` arrays and convert them via `arr.astype(np.float32) / 32768.0`.

---

## 3. Prioritization Matrix for Post-MVP Refinement

| Recommendation | Category | Priority | Risk | Breaking Change? |
|---|---|:---:|:---:|:---:|
| **Add `VAD/__init__.py` top-level facade** | Ergonomics | High | Minimal | No |
| **Add context manager (`with`) support** | Lifecycle / Safety | High | Zero | No |
| **Add `ThreeTrackASRCoordinator` alias** | Documentation / DX | Medium | Zero | No |
| **Consolidate Config imports in `meeting_audio.asr.config`** | Ergonomics | Medium | Zero | No |
| **Accept `int16` arrays in `coordinator.feed_audio`** | Robustness | Medium | Low | No |
| **Add true file-path loading to `process_file`** | Usability | Low | Low | No |
