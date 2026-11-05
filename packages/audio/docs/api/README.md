# Meeting Intelligence Assistant (MIA) — API Documentation Index

**Phase:** 7C.6 — Public API Documentation & Developer Handoff  
**Repository:** Meeting Intelligence Assistant
**Status:** Component interface guide. Start with the [current WAV runbook](../RUNBOOK.md).
Historical phase reports describe the original development environment.

---

## 1. Documentation Map

Welcome to the developer-facing API documentation for the Voice Activity Detection (VAD) and Automated Speech Recognition (ASR) subsystems.

| Document | Description | Key Modules Documented |
|---|---|---|
| [**VAD API Reference Guide**](VAD_API_GUIDE.md) | Comprehensive API reference for Multi-Band Voice Activity Detection across streaming and offline modes. | `VADStreamingSession`, `VADOfflineRunner`, `VADNonCausalRunner`, `VADPipelineRouter`, `VADIngestAdapter`, `StreamingAudioHandoffBuffer` |
| [**ASR API Reference Guide**](ASR_API_GUIDE.md) | Comprehensive API reference for the Three-Track ASR Subsystem (S01 Streaming, S02 Transducer, S06B Refinement). | `DualTrackASRCoordinator`, `create_canonical_coordinator`, `SherpaZipformerStreamingBackend`, `SherpaZipformerOfflineBackend`, `PhoWhisperOfflineBackend`, `ASRTranscriptionService` |
| [**Module Integration Guide**](MODULE_INTEGRATION_GUIDE.md) | Architecture and integration guide for standalone VAD, standalone ASR, or unified VAD+ASR pipelines. | Timestamp projection rules ($t_{\text{session}} = \text{crop\_start} + t_{\text{rel}}$), threading model, lifecycle management, error handling |
| [**API Gaps & Architectural Recommendations**](API_GAPS_AND_RECOMMENDATIONS.md) | Usability analysis of existing interfaces, package import ergonomics, and proposed non-breaking improvements. | Interface design notes, import fragmentation review, proposed future facades |
| [**Phase 7C.6 Documentation Report**](PHASE_7C_6_API_DOCUMENTATION_REPORT.md) | Pre-release verification handoff report, audited symbol inventory, and runnable example verification logs. | Verification sign-off, test matrix, evidence labels |

---

## 2. Quick Start: 30-Second Example

The fastest way to transcribe continuous audio using canonical defaults:

```python
import numpy as np
from meeting_audio.asr.config import create_canonical_coordinator
from meeting_audio.asr.coordinator import TranscriptEvent, TranscriptEventType

def on_event(evt: TranscriptEvent):
    if evt.event_type == TranscriptEventType.PARTIAL_REVISION:
        print(f"\r[Preview] {evt.text}", end="", flush=True)
    elif evt.event_type == TranscriptEventType.OFFLINE_FINAL:
        print(f"\n[Authoritative] {evt.timestamp_s:.2f}s: {evt.text}")

# 1. Initialize Canonical Coordinator
coordinator = create_canonical_coordinator(event_listener=on_event)

try:
    # 2. Ingest continuous audio chunks (16 kHz mono float32)
    # coordinator.feed_audio(chunk)
    pass
finally:
    # 3. Clean teardown
    coordinator.close()
```

For complete runnable scripts, see the [Runnable Code Examples](#4-runnable-code-examples) section below.

---

## 3. Environment & Prerequisites

### 3.1. Python & Runtime Requirements
- **Python:** 3.12 64-bit recommended (Python 3.13 supported for DSP/VAD).
- **Core Dependencies:**
  - `numpy >= 2` and `scipy >= 1.13` (declared by `meeting-audio`)
  - `soundfile >= 0.13` (optional `asr` extra)
  - `sherpa-onnx >= 2.0.1` (Native ONNX Runtime bindings for S01 & S02)
  - `faster-whisper >= 1.0.0` / `ctranslate2 >= 4.0.0` (Native transformer engine for S06B)
  - PyTorch is optional for the separate ML module, not required by ONNX ASR.

### 3.2. Model Checkpoints & Licensing Disclosure
The production backends utilize pretrained acoustic models:
- **S01 Streaming:** `hynt/Zipformer-30M-RNNT-Streaming-6000h` (ONNX FP16)
- **S02 Offline:** `hynt/ZipFormer-150M-CR-CTC-RNNT-6000h` (ONNX INT8)
- **S06B Refinement:** `vinai/PhoWhisper-small` (CTranslate2 INT8)

> [!WARNING]
> **Licensing Notice:** Pretrained models are distributed under research/non-commercial licenses (`CC-BY-NC-ND-4.0` or academic checkpoints). Commercial applications must verify licensing compliance or retrain weights on custom proprietary datasets.

---

## 4. Runnable Code Examples

Five self-contained, verified examples are provided in `packages/audio/examples/`:

| Example File | Description | Execution Command | Audio Source / Dependencies |
|---|---|---|---|
| [`vad_streaming_example.py`](../../examples/vad_streaming_example.py) | Causal online VAD processing with simulated live streaming chunks. | `uv run --no-sync python packages/audio/examples/vad_streaming_example.py` | In-memory synthetic tone (self-contained, no external files required) |
| [`vad_offline_example.py`](../../examples/vad_offline_example.py) | Batch audio processing comparing causal vs non-causal bidirectional VAD. | `uv run --no-sync python packages/audio/examples/vad_offline_example.py` | In-memory synthetic tone with noise step (self-contained) |
| [`asr_streaming_example.py`](../../examples/asr_streaming_example.py) | Standalone Track 1 (S01 Zipformer 30M) streaming decoding session. | `uv run --no-sync python packages/audio/examples/asr_streaming_example.py` | Real audio (`FPTOpenSpeechData_Set001_V0.1_000004.mp3`) with synthetic fallback |
| [`asr_offline_example.py`](../../examples/asr_offline_example.py) | Standalone Track 2 (S02 Zipformer 150M) offline transcription and timeline projection. | `uv run --no-sync python packages/audio/examples/asr_offline_example.py` | Real audio (`FPTOpenSpeechData_Set001_V0.1_000004.mp3`) with synthetic fallback |
| [`vad_asr_pipeline_example.py`](../../examples/vad_asr_pipeline_example.py) | Complete end-to-end continuous meeting pipeline (VAD + S01 + S02 + S06B). | `uv run --no-sync python packages/audio/examples/vad_asr_pipeline_example.py` | Real audio (`FPTOpenSpeechData_Set001_V0.1_000004.mp3`) with synthetic fallback |
