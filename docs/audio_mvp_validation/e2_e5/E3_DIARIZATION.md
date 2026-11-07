# E3 — data gate and real default diarization diagnostics
Run `20261106T122751Z`. Artifacts: `C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z`. No production source/model/contract/default changes. No stage/commit/push/merge.

**Accuracy / DER: BLOCKED BY REFERENCE DATA.** No extra E3 model runs were authorized or performed. Raw E2/E4 diarization traces are reused; no three-to-five-clip batch was manufactured.

Source discovery found no RTTM/TextGrid/speaker CSV/JSON reference in the four related project checkouts searched. D1 reports zero rows with speaker_annotation_available=True (`protection.json`). Pilot source groups/utterance labels are not speaker-time ground truth. No diarizer output becomes its own reference; DER/missed speech/false alarm/confusion are unavailable.

Actual default chain: PyannoteDiarizer → PretrainedSpeakerEmbeddingExtractor with embed_fn=None / inference_model=None → AcousticSpectralEmbeddingExtractor → OnlineSpeakerRegistry. CPU NumPy, no neural weight identifier because no neural model was loaded. The model_name string is not proof of neural execution. Existing energy threshold .02 and registry thresholds are unchanged; the default fallback is not a newly substituted architecture.

Real backend calls reused: 17. Original raw turns, interval/confidence, registry IDs, normalized public observations and producer lifecycle are traceable by input hashes. All 17 final public units retain speaker_id=None under stability threshold 3. Quiet variants produce no raw turns under the existing speaker-energy gate while ASR text survives. Returning raw speaker-01 across subwindows is cluster continuity only; human identity/returns/merging/overlap quality is unverified.

Reconciliation reduces named-label coverage, intentionally preserving uncertainty. It cannot be called more/less accurate without labels. Cross-content experimental confirmation stays false (Phase 4 adverse-label risk preserved). Attention-based DTW is a design proposal; `Diarization/DTW.py` is empty and no such behavior is claimed tested.

Minimum reference bundle and simple collection process: DATA_REQUIREMENTS.md. A proposed future DER protocol must declare collar, overlap inclusion, scoring regions and optimal speaker mapping; no DER protocol/result was fabricated here.
