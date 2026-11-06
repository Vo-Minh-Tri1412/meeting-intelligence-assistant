# E1 — Executive summary

**PASS WITH LIMITATIONS — completed three-model diagnostic comparison.**

Run `20261106T103524Z`. Genuine inference: 1,041 clips/model, 3,123 full-run predictions, plus 3 smoke clips/model. Scored rows: 3015; missing/inference/scoring failures: 0. Tier A/B/C remain separate; default production routes and existing architecture are preserved.

## Tier A — reviewer-reported MATCH references (5 FPT clips)

| Model | n | normalized WER | normalized CER | strict WER | strict CER | RTF | failures | peak RAM MiB | VRAM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| S01 | 5 | 6.25% | 2.99% | 100.00% | 99.16% | 0.0433 | 0.00% | 300.8 | N/A CPU |
| S02 | 5 | 0.00% | 0.00% | 100.00% | 99.16% | 0.0323 | 0.00% | 755.7 | N/A CPU |
| PhoWhisper | 5 | 3.12% | 0.85% | 17.65% | 3.78% | 0.9035 | 0.00% | 601.4 | N/A CPU |

Only five current MATCH records also meet D1 eligibility and exact identity checks. This small, manually selected group cannot certify model accuracy or ranking.

## Tier B — provisional-reference FPT diagnostic (1,000 clips)

| Model | n | normalized WER | normalized CER | strict WER | strict CER | RTF | failures | peak RAM MiB | VRAM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| S01 | 1000 | 9.85% | 6.42% | 100.61% | 99.57% | 0.0654 | 0.00% | 300.8 | N/A CPU |
| S02 | 1000 | 4.78% | 3.04% | 100.18% | 99.20% | 0.0516 | 0.00% | 755.7 | N/A CPU |
| PhoWhisper | 1000 | 2.90% | 2.08% | 16.80% | 5.55% | 0.6954 | 0.00% | 601.4 | N/A CPU |

1.35983 hours; 34 observed strata; seed 20261106; rare-stratum round-robin, not population weighted. WER is whitespace syllable/token-oriented; CER excludes spaces. Strict/normalized definitions and runtime measurement boundaries are in README.md. No reference text is used to guide inference.

Strict scores for S01/S02 are dominated by uppercase model output versus lowercase reference text. They are format-sensitive measurements and must not be read as approximately 100% acoustic recognition failure. Normalized scores preserve accents/digits; orthographic variants such as khỏe/khoẻ still count as errors.

S01/S02 have FPT corpus-level training exposure; local file membership is UNKNOWN. PhoWhisper exposure may differ. These tables establish performance against selected supplied references, not a training-independent generalization winner or production acceptance.

## Readiness and interpretation

| Model | Actual mode | Full inference status |
|---|---|---|
| PhoWhisper | offline_full_clip_small_int8_beam1_no_vad_no_prev_context | REAL_INFERENCE_COMPLETED: 1041/1041 |
| S01 | native_stateful_streaming_chunk32_unpaced | REAL_INFERENCE_COMPLETED: 1041/1041 |
| S02 | offline_full_clip | REAL_INFERENCE_COMPLETED: 1041/1041 |

S01 is native stateful streaming chunk32, fed without wall-clock pacing; S02 is the existing INT8 offline transducer variant; PhoWhisper is the existing small CT2 INT8 offline variant. All use CPU/two threads and identical prepared 16 kHz float32 waveforms. This is not a new ASR architecture.

38 actual D2 reviews were snapshotted read-only: 20 MATCH, 16 OTHER, 1 UNCERTAIN, 1 MISMATCH. Five are scored in A, zero in B, and 33 evaluated in C. Fifteen MATCH remain unscored because of D1 quarantine. The 14 selected-reference identity rejections include non-MATCH records without a selected answer; they are not 14 stale MATCH records.

36 Tier C clips comprise 17 FPT, 8 clean-derived pilot and 11 mixed-derived pilot clips. They are unscored observations, including five zero-signal clips. Pilot transformations span four underlying source groups and are not independent utterances.

**Verified no-speech finding:** on the five proven digital-zero inputs, S01 outputs are empty 5/5; S02 and PhoWhisper outputs are nonempty 5/5 each. S02 produces short words such as VÀ/TÔI/KHI; PhoWhisper produces full sentences. Exact source/input hashes and raw text are retained in zero_signal_examples.json. This demonstrates standalone backend hallucination on these inputs; it does not prove that the production VAD-gated pipeline forwards such inputs, nor close a broad no-speech audit.

Unique-reference sensitivity retains 932 B clips; 39 repeated-text groups, largest 6. Outcome-blind selection and results are in unique_reference_sensitivity.json. Byte deduplication and this sensitivity do not certify linguistic independence.

Source preprocessing is explicit: mono, rational resampling and [-1,1] clamping; 191 Tier B clips have 1,411 clamped resampled samples in total. Original audio/transcripts are untouched. None of the 62 D1 near-candidate edges has both endpoints in the scored set; the shortlist is not exhaustive.

RAM is process peak, VRAM unavailable (CPU; CUDA devices=0). RTF measures unpaced compute and includes adapter finalization, not onset latency. Other desktop work and verification tests shared this host during parts of execution; CPU contention is uncontrolled. Model load timing includes hashing/imports. Do not treat small timing differences as controlled causal comparisons.

Dataset/model rights remain LICENSE_REVIEW_REQUIRED; the existing Pho license metadata discrepancy is disclosed in README.md. No meeting-endurance, DER, speaker independence or production streaming claim is made.

## Verification and source protection

Protected baseline: 214 files unchanged. Fresh source rehash: 1042/1042 unchanged, including original reference TXT. D2 reviews remain identical. Model assets and the isolated Pho copies match their recorded originals. External source hashes were collected during inference, not before phase start; this limited snapshot is labeled accordingly.

Branch `feat/audio-vad-pipeline`, HEAD `6b93a1a76a9950777e01f215559cd97620274e00`, MERGE_HEAD `e1b7fb170463a6df8b8a10be6f83b1331dbe5199`. Existing tracked status unchanged; final counts {'staged': 71, 'unstaged': 7, 'untracked_entries': 64}. No staging/commit/push/merge/reset/clean.

See TEST_MATRIX.md and raw logs for synthetic/fixture, real-data, and genuine-model evidence separately. See MODEL_COMPARISON.md for intervals, edit counts, difficult strata and error examples. E1 ends here. Proposed next check: verify existing no-speech gating at the VAD→ASR integration boundary against these five observed failures, preserving the current VAD/ASR architecture. No follow-up implementation is started.
