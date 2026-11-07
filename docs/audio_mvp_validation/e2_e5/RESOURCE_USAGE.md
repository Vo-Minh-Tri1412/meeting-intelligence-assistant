# Actual bounded compute/resource use
Run `20261106T122751Z`. Artifacts: `C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z`. No production source/model/contract/default changes. No stage/commit/push/merge.

```json
{
  "cases": 24,
  "E2_cases": 23,
  "E3_extra_inference": 0,
  "E4_cases": 1,
  "unique_original_audio_sources": 15,
  "audio_seconds": 146.892,
  "pipeline_elapsed_s": 12.980029700440355,
  "s01_accept_calls": 471,
  "s01_finalize_api_calls": 41,
  "s02_inference_calls": 17,
  "diarizer_calls_existing_spectral_backend": 17,
  "neural_diarization_model_calls": 0,
  "phowhisper_calls": 0,
  "public_content_units": 17,
  "public_payloads_including_revisions": 34,
  "public_named_speakers": 0,
  "peak_working_set_bytes": 1179770880,
  "sampled_peak_rss_bytes": 1174872064,
  "vram": "UNAVAILABLE; CPU inference only",
  "threads_per_model": 2,
  "successful_worker_model_load_observations_s": [
    4.612781899981201,
    4.723802399937995,
    5.120471399975941
  ],
  "model_load_note": "Three successful worker processes; initial external-env initialization failed before inference. Repeated load_s per case is not summed.",
  "latency_scope": "Unpaced in-process feed/flush/close after model/app construction; not real-time/network/onset latency; regression tests shared host"
}
```
S01 accept/finalize counts are API operations, not ONNX kernel counts; cached/idempotent finalization may appear. S02 calls are actual transcriptions. Diarizer calls use the existing non-neural spectral backend; do not present them as neural-model inference. No E1-scale run, PhoWhisper rerun, model search, or 30–180min endurance workload occurred.

Peak working set is process-lifetime (both ASR models, imports and application together), sampled RSS at 20ms plus Windows peak counter. It is not a weight-only footprint, per-speaker memory, GPU VRAM, or production bound. CPU model threads=2; sequential cases, native offline default synchronous. Test/desktop contention is uncontrolled. Unpaced elapsed excludes model/app construction; per-worker load_s repeats in case records and must not be summed across cases. Active package versions/executable are in environment.json. All packages pre-existed; no environment installation occurred.
