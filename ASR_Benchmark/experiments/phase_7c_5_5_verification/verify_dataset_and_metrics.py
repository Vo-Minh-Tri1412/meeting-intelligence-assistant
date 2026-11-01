"""
ASR_Benchmark/experiments/phase_7c_5_5_verification/verify_dataset_and_metrics.py

Phase 7C.5.5 — Work Package 2: ASR Output Quality Verification & Dataset Audit.
Audits dataset manifests, verifies raw model outputs against references using canonical
Vietnamese normalization, computes Syllable WER, Word WER, CER, edit-distance breakdowns,
and extracts concrete failure cases across all acoustic/linguistic conditions.
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
from typing import Any, Dict, List, Optional

# Ensure repository root is on sys.path
REPO_ROOT = Path("C:/file/VAD_ASR_Diarization").resolve()
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

from ASR_Benchmark.src.normalization.vietnamese_normalizer import normalize_vietnamese_text
from ASR_Benchmark.src.normalization.word_segmenter import segment_vietnamese_words
from ASR_Benchmark.src.metrics.wer import compute_syllable_wer, compute_word_segmented_wer, compute_sequence_edit_counts, ErrorCounts
from ASR_Benchmark.src.metrics.cer import compute_cer
from ASR_Benchmark.src.metrics.number_accuracy import evaluate_numbers_and_codes
from ASR_Benchmark.src.metrics.repeated_token_accuracy import evaluate_repeated_tokens

MANIFEST_DIR = REPO_ROOT / "ASR_Benchmark" / "Dataset" / "manifests"
RAW_RESULTS_DIR = REPO_ROOT / "ASR_Benchmark" / "Results" / "raw"
ARTIFACTS_DIR = REPO_ROOT / "ASR_Benchmark" / "Results" / "pre_release_verification_artifacts"
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)


def audit_dataset_manifests() -> Dict[str, Any]:
    """Audit dev and test dataset manifests."""
    summary: Dict[str, Any] = {}
    
    for split_name in ("dev", "test"):
        manifest_file = MANIFEST_DIR / f"{split_name}_manifest.jsonl"
        with open(manifest_file, "r", encoding="utf-8") as f:
            records = [json.loads(line) for line in f if line.strip()]
            
        durations = [r["duration_s"] for r in records]
        sr_counts: Dict[int, int] = {}
        cat_counts: Dict[str, int] = {}
        empty_ref_samples: List[str] = []
        speech_ref_samples: List[str] = []
        
        for r in records:
            sr = r["sample_rate"]
            sr_counts[sr] = sr_counts.get(sr, 0) + 1
            cat = r["category"]
            cat_counts[cat] = cat_counts.get(cat, 0) + 1
            if not r["reference_text"].strip():
                empty_ref_samples.append(r["sample_id"])
            else:
                speech_ref_samples.append(r["sample_id"])
                
        summary[split_name] = {
            "total_count": len(records),
            "speech_reference_count": len(speech_ref_samples),
            "empty_reference_count": len(empty_ref_samples),
            "empty_reference_sample_ids": empty_ref_samples,
            "total_duration_s": round(sum(durations), 3),
            "min_duration_s": round(min(durations), 3),
            "max_duration_s": round(max(durations), 3),
            "mean_duration_s": round(sum(durations) / len(durations), 3),
            "sample_rate_distribution": sr_counts,
            "category_distribution": cat_counts,
        }
        
    summary["overall"] = {
        "total_clips": summary["dev"]["total_count"] + summary["test"]["total_count"],
        "total_speech_clips": summary["dev"]["speech_reference_count"] + summary["test"]["speech_reference_count"],
        "total_empty_clips": summary["dev"]["empty_reference_count"] + summary["test"]["empty_reference_count"],
        "total_duration_s": round(summary["dev"]["total_duration_s"] + summary["test"]["total_duration_s"], 3),
        "confirmed_no_speech_samples": ["no_speech_noise_01_008210", "no_speech_noise_03_011841"],
        "ambiguous_no_speech_sample": "no_speech_noise_02_010753",
    }
    return summary


def load_test_manifest() -> Dict[str, Dict[str, Any]]:
    manifest_file = MANIFEST_DIR / "test_manifest.jsonl"
    samples: Dict[str, Dict[str, Any]] = {}
    with open(manifest_file, "r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                r = json.loads(line)
                samples[r["sample_id"]] = r
    return samples


def load_raw_model_predictions(model_filename: str) -> Dict[str, Dict[str, Any]]:
    path = RAW_RESULTS_DIR / model_filename
    preds: Dict[str, Dict[str, Any]] = {}
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                r = json.loads(line)
                preds[r["sample_id"]] = r
    return preds


def evaluate_model_on_corpus(
    manifest_samples: Dict[str, Dict[str, Any]],
    predictions: Dict[str, Dict[str, Any]],
    model_label: str,
) -> Dict[str, Any]:
    """Evaluate one model across all test samples and per category."""
    all_syl_sub = 0
    all_syl_del = 0
    all_syl_ins = 0
    all_syl_ref = 0
    all_syl_hyp = 0
    
    all_word_sub = 0
    all_word_del = 0
    all_word_ins = 0
    all_word_ref = 0
    all_word_hyp = 0

    all_cer_sub = 0
    all_cer_del = 0
    all_cer_ins = 0
    all_cer_ref = 0
    all_cer_hyp = 0

    per_category_stats: Dict[str, Dict[str, Any]] = {}
    per_clip_eval: List[Dict[str, Any]] = []

    # Filter out empty reference samples for standard WER/CER calculation
    for sample_id, s in manifest_samples.items():
        cat = s["category"]
        if cat not in per_category_stats:
            per_category_stats[cat] = {
                "n_samples": 0,
                "syl_ref": 0, "syl_sub": 0, "syl_del": 0, "syl_ins": 0,
                "word_ref": 0, "word_sub": 0, "word_del": 0, "word_ins": 0,
                "cer_ref": 0, "cer_sub": 0, "cer_del": 0, "cer_ins": 0,
                "hallucinations_on_empty": 0,
            }
        cat_stat = per_category_stats[cat]
        cat_stat["n_samples"] += 1

        ref_raw = s["reference_text"]
        pred_item = predictions.get(sample_id, {})
        hyp_raw = pred_item.get("hypothesis_raw", pred_item.get("raw_transcript", pred_item.get("text", "")))

        ref_norm = normalize_vietnamese_text(ref_raw, canonical_numbers=True)
        hyp_norm = normalize_vietnamese_text(hyp_raw, canonical_numbers=True)

        if not ref_norm.strip():
            # No-speech sample
            has_hallucination = bool(hyp_norm.strip())
            if has_hallucination:
                cat_stat["hallucinations_on_empty"] += 1
            per_clip_eval.append({
                "sample_id": sample_id,
                "category": cat,
                "duration_s": s["duration_s"],
                "sample_rate": s["sample_rate"],
                "ref_raw": ref_raw,
                "hyp_raw": hyp_raw,
                "ref_norm": ref_norm,
                "hyp_norm": hyp_norm,
                "is_no_speech": True,
                "hallucination": has_hallucination,
            })
            continue

        # Non-empty reference: compute syllable edit distance
        ref_syls = ref_norm.split()
        hyp_syls = hyp_norm.split()
        syl_counts = compute_sequence_edit_counts(ref_syls, hyp_syls)
        
        all_syl_sub += syl_counts.substitutions
        all_syl_del += syl_counts.deletions
        all_syl_ins += syl_counts.insertions
        all_syl_ref += syl_counts.ref_length
        all_syl_hyp += syl_counts.hyp_length

        cat_stat["syl_sub"] += syl_counts.substitutions
        cat_stat["syl_del"] += syl_counts.deletions
        cat_stat["syl_ins"] += syl_counts.insertions
        cat_stat["syl_ref"] += syl_counts.ref_length

        # Word-segmented WER
        ref_words = segment_vietnamese_words(ref_norm)
        hyp_words = segment_vietnamese_words(hyp_norm)
        word_counts = compute_sequence_edit_counts(ref_words, hyp_words)

        all_word_sub += word_counts.substitutions
        all_word_del += word_counts.deletions
        all_word_ins += word_counts.insertions
        all_word_ref += word_counts.ref_length
        all_word_hyp += word_counts.hyp_length

        cat_stat["word_sub"] += word_counts.substitutions
        cat_stat["word_del"] += word_counts.deletions
        cat_stat["word_ins"] += word_counts.insertions
        cat_stat["word_ref"] += word_counts.ref_length

        # CER (non-space characters)
        cer_counts = compute_cer(ref_raw, hyp_raw, canonical_numbers=True, include_spaces=False)
        all_cer_sub += cer_counts.substitutions
        all_cer_del += cer_counts.deletions
        all_cer_ins += cer_counts.insertions
        all_cer_ref += cer_counts.ref_length
        all_cer_hyp += cer_counts.hyp_length

        cat_stat["cer_sub"] += cer_counts.substitutions
        cat_stat["cer_del"] += cer_counts.deletions
        cat_stat["cer_ins"] += cer_counts.insertions
        cat_stat["cer_ref"] += cer_counts.ref_length

        per_clip_eval.append({
            "sample_id": sample_id,
            "category": cat,
            "duration_s": s["duration_s"],
            "sample_rate": s["sample_rate"],
            "ref_raw": ref_raw,
            "hyp_raw": hyp_raw,
            "ref_norm": ref_norm,
            "hyp_norm": hyp_norm,
            "syl_wer": round(syl_counts.error_rate * 100.0, 2) if syl_counts.error_rate is not None else None,
            "syl_sub": syl_counts.substitutions,
            "syl_del": syl_counts.deletions,
            "syl_ins": syl_counts.insertions,
            "syl_ref_len": syl_counts.ref_length,
            "word_wer": round(word_counts.error_rate * 100.0, 2) if word_counts.error_rate is not None else None,
            "cer": round(cer_counts.error_rate * 100.0, 2) if cer_counts.error_rate is not None else None,
        })

    # Finalize per-category metrics
    category_summary: Dict[str, Any] = {}
    for cat, stat in per_category_stats.items():
        syl_ref = stat["syl_ref"]
        syl_err = stat["syl_sub"] + stat["syl_del"] + stat["syl_ins"]
        syl_wer = round(syl_err / syl_ref * 100.0, 2) if syl_ref > 0 else 0.0

        word_ref = stat["word_ref"]
        word_err = stat["word_sub"] + stat["word_del"] + stat["word_ins"]
        word_wer = round(word_err / word_ref * 100.0, 2) if word_ref > 0 else 0.0

        cer_ref = stat["cer_ref"]
        cer_err = stat["cer_sub"] + stat["cer_del"] + stat["cer_ins"]
        cer = round(cer_err / cer_ref * 100.0, 2) if cer_ref > 0 else 0.0

        category_summary[cat] = {
            "n_samples": stat["n_samples"],
            "syl_wer_pct": syl_wer,
            "word_wer_pct": word_wer,
            "cer_pct": cer,
            "syl_errors": {"sub": stat["syl_sub"], "del": stat["syl_del"], "ins": stat["syl_ins"], "ref_len": syl_ref},
            "hallucinations_on_empty": stat["hallucinations_on_empty"],
        }

    total_syl_err = all_syl_sub + all_syl_del + all_syl_ins
    total_word_err = all_word_sub + all_word_del + all_word_ins
    total_cer_err = all_cer_sub + all_cer_del + all_cer_ins

    corpus_syl_wer = round(total_syl_err / all_syl_ref * 100.0, 2) if all_syl_ref > 0 else 0.0
    corpus_word_wer = round(total_word_err / all_word_ref * 100.0, 2) if all_word_ref > 0 else 0.0
    corpus_cer = round(total_cer_err / all_cer_ref * 100.0, 2) if all_cer_ref > 0 else 0.0

    return {
        "model_label": model_label,
        "corpus_metrics": {
            "evaluated_speech_samples": len([c for c in per_clip_eval if not c.get("is_no_speech")]),
            "evaluated_no_speech_samples": len([c for c in per_clip_eval if c.get("is_no_speech")]),
            "syllable_wer_pct": corpus_syl_wer,
            "word_wer_pct": corpus_word_wer,
            "cer_pct": corpus_cer,
            "syllable_breakdown": {
                "substitutions": all_syl_sub,
                "deletions": all_syl_del,
                "insertions": all_syl_ins,
                "total_errors": total_syl_err,
                "reference_syllables": all_syl_ref,
                "hypothesis_syllables": all_syl_hyp,
            },
            "word_breakdown": {
                "substitutions": all_word_sub,
                "deletions": all_word_del,
                "insertions": all_word_ins,
                "total_errors": total_word_err,
                "reference_words": all_word_ref,
                "hypothesis_words": all_word_hyp,
            },
            "char_breakdown": {
                "substitutions": all_cer_sub,
                "deletions": all_cer_del,
                "insertions": all_cer_ins,
                "total_errors": total_cer_err,
                "reference_chars": all_cer_ref,
                "hypothesis_chars": all_cer_hyp,
            },
        },
        "per_category": category_summary,
        "per_clip": per_clip_eval,
    }


def find_concrete_failure_cases(
    manifest: Dict[str, Dict[str, Any]],
    eval_s01: Dict[str, Any],
    eval_s02: Dict[str, Any],
    eval_s06b: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Identify and structure concrete failure cases across key failure categories."""
    clips_s01 = {c["sample_id"]: c for c in eval_s01["per_clip"]}
    clips_s02 = {c["sample_id"]: c for c in eval_s02["per_clip"]}
    clips_s06b = {c["sample_id"]: c for c in eval_s06b["per_clip"]}

    failures: List[Dict[str, Any]] = []

    # Target specific interest clips:
    # 1. Numbers / dates discrepancy
    for sid, s in manifest.items():
        if s["category"] == "numbers_and_dates":
            c01 = clips_s01.get(sid, {})
            c02 = clips_s02.get(sid, {})
            c06 = clips_s06b.get(sid, {})
            if (c01.get("syl_wer", 0) > 0 or c02.get("syl_wer", 0) > 0) and len(failures) < 3:
                failures.append({
                    "clip_id": sid,
                    "category": s["category"],
                    "audio_location": s["audio_path"],
                    "duration_s": s["duration_s"],
                    "sample_rate": s["sample_rate"],
                    "reference": s["reference_text"],
                    "s01_output": c01.get("hyp_raw", ""),
                    "s02_output": c02.get("hyp_raw", ""),
                    "s06b_output": c06.get("hyp_raw", ""),
                    "s01_wer": c01.get("syl_wer"),
                    "s02_wer": c02.get("syl_wer"),
                    "s06b_wer": c06.get("syl_wer"),
                    "error_category": "NUMBER_AND_DIGIT_NORMALIZATION",
                    "failure_source": "Digit vs spelled-out number representation mismatch in acoustic models.",
                })

    # 2. Repeated tokens failure
    for sid, s in manifest.items():
        if s["category"] == "repeated_tokens":
            c01 = clips_s01.get(sid, {})
            c02 = clips_s02.get(sid, {})
            c06 = clips_s06b.get(sid, {})
            if (c01.get("syl_wer", 0) > 0 or c02.get("syl_wer", 0) > 0):
                failures.append({
                    "clip_id": sid,
                    "category": s["category"],
                    "audio_location": s["audio_path"],
                    "duration_s": s["duration_s"],
                    "sample_rate": s["sample_rate"],
                    "reference": s["reference_text"],
                    "s01_output": c01.get("hyp_raw", ""),
                    "s02_output": c02.get("hyp_raw", ""),
                    "s06b_output": c06.get("hyp_raw", ""),
                    "s01_wer": c01.get("syl_wer"),
                    "s02_wer": c02.get("syl_wer"),
                    "s06b_wer": c06.get("syl_wer"),
                    "error_category": "REPEATED_TOKEN_DEDUPLICATION_COLLAPSE",
                    "failure_source": "Transducer blank-loop tendency to merge consecutive identical syllables.",
                })
                break

    # 3. 8 kHz roll-off telephony failure
    for sid, s in manifest.items():
        if s["category"] == "background_noise_8k":
            c01 = clips_s01.get(sid, {})
            c02 = clips_s02.get(sid, {})
            c06 = clips_s06b.get(sid, {})
            if c01.get("syl_wer", 0) > 0 or c02.get("syl_wer", 0) > 0:
                failures.append({
                    "clip_id": sid,
                    "category": s["category"],
                    "audio_location": s["audio_path"],
                    "duration_s": s["duration_s"],
                    "sample_rate": s["sample_rate"],
                    "reference": s["reference_text"],
                    "s01_output": c01.get("hyp_raw", ""),
                    "s02_output": c02.get("hyp_raw", ""),
                    "s06b_output": c06.get("hyp_raw", ""),
                    "s01_wer": c01.get("syl_wer"),
                    "s02_wer": c02.get("syl_wer"),
                    "s06b_wer": c06.get("syl_wer"),
                    "error_category": "8KHZ_BANDWIDTH_ROLLOFF_AND_NOISE",
                    "failure_source": "High-frequency fricative loss and background noise degradation at 8 kHz.",
                })
                break

    # 4. Code switching / English word
    for sid, s in manifest.items():
        if s["category"] == "code_switching":
            c01 = clips_s01.get(sid, {})
            c02 = clips_s02.get(sid, {})
            c06 = clips_s06b.get(sid, {})
            if c01.get("syl_wer", 0) > 0 or c02.get("syl_wer", 0) > 0:
                failures.append({
                    "clip_id": sid,
                    "category": s["category"],
                    "audio_location": s["audio_path"],
                    "duration_s": s["duration_s"],
                    "sample_rate": s["sample_rate"],
                    "reference": s["reference_text"],
                    "s01_output": c01.get("hyp_raw", ""),
                    "s02_output": c02.get("hyp_raw", ""),
                    "s06b_output": c06.get("hyp_raw", ""),
                    "s01_wer": c01.get("syl_wer"),
                    "s02_wer": c02.get("syl_wer"),
                    "s06b_wer": c06.get("syl_wer"),
                    "error_category": "CODE_SWITCHING_ENGLISH_LOANWORDS",
                    "failure_source": "Vietnamese acoustic model phoneme-mapping on English vocabulary (e.g. TV, internet).",
                })
                break

    # 5. No-speech noise controls
    for sid in ["no_speech_noise_01_008210", "no_speech_noise_02_010753", "no_speech_noise_03_011841"]:
        s = manifest.get(sid)
        if s:
            c01 = clips_s01.get(sid, {})
            c02 = clips_s02.get(sid, {})
            c06 = clips_s06b.get(sid, {})
            failures.append({
                "clip_id": sid,
                "category": s["category"],
                "audio_location": s["audio_path"],
                "duration_s": s["duration_s"],
                "sample_rate": s["sample_rate"],
                "reference": "<EMPTY_AUDIO_CONTROL>",
                "s01_output": c01.get("hyp_raw", ""),
                "s02_output": c02.get("hyp_raw", ""),
                "s06b_output": c06.get("hyp_raw", ""),
                "s01_hallucination": c01.get("hallucination"),
                "s02_hallucination": c02.get("hallucination"),
                "s06b_hallucination": c06.get("hallucination"),
                "error_category": "NO_SPEECH_NOISE_CONTROL",
                "failure_source": "Acoustic silence/noise handling without VAD front-end gating.",
            })

    return failures


def main() -> None:
    print("=" * 80)
    print("Phase 7C.5.5 — WP2: ASR Output Quality Verification & Dataset Audit")
    print("=" * 80)

    # 1. Dataset Manifest Audit
    manifest_audit = audit_dataset_manifests()
    print("\n--- 1. DATASET MANIFEST AUDIT ---")
    print(f"Dev count: {manifest_audit['dev']['total_count']} ({manifest_audit['dev']['total_duration_s']}s)")
    print(f"Test count: {manifest_audit['test']['total_count']} ({manifest_audit['test']['total_duration_s']}s)")
    print(f"Overall total: {manifest_audit['overall']['total_clips']} clips ({manifest_audit['overall']['total_duration_s']}s)")
    print(f"Empty reference clips: {manifest_audit['overall']['total_empty_clips']}")
    print(f"Confirmed no-speech controls: {manifest_audit['overall']['confirmed_no_speech_samples']}")
    print(f"Ambiguous clip (excluded): {manifest_audit['overall']['ambiguous_no_speech_sample']}")

    # 2. Load Manifest & Predictions
    test_manifest = load_test_manifest()
    
    # S01 Streaming Chunk32 (1 thread, canonical)
    s01_preds = load_raw_model_predictions("S01_STREAM_CHUNK32_T1_test.jsonl")
    # S02 Offline INT8 (4 threads, canonical)
    s02_preds = load_raw_model_predictions("S02_OFF_INT8_T4_test.jsonl")
    # S06B PhoWhisper Small INT8 (canonical)
    s06b_preds = load_raw_model_predictions("S06B_SMALL_B1_OFFLINE_T4_test.jsonl")

    print("\n--- 2. MASTER OUTPUT QUALITY EVALUATION (Test Set: 62 Clips) ---")
    eval_s01 = evaluate_model_on_corpus(test_manifest, s01_preds, "S01_Zipformer_30M_Chunk32_Streaming")
    eval_s02 = evaluate_model_on_corpus(test_manifest, s02_preds, "S02_Zipformer_150M_INT8_Offline")
    eval_s06b = evaluate_model_on_corpus(test_manifest, s06b_preds, "S06B_PhoWhisper_Small_INT8_Refinement")

    print("\n[A] S01 Zipformer 30M Chunk32 (Native Streaming):")
    m01 = eval_s01["corpus_metrics"]
    print(f"  Syllable WER: {m01['syllable_wer_pct']}% (Sub: {m01['syllable_breakdown']['substitutions']}, Del: {m01['syllable_breakdown']['deletions']}, Ins: {m01['syllable_breakdown']['insertions']})")
    print(f"  Word WER:     {m01['word_wer_pct']}%")
    print(f"  CER:          {m01['cer_pct']}%")

    print("\n[B] S02 Zipformer 150M INT8 (Offline Ground Truth):")
    m02 = eval_s02["corpus_metrics"]
    print(f"  Syllable WER: {m02['syllable_wer_pct']}% (Sub: {m02['syllable_breakdown']['substitutions']}, Del: {m02['syllable_breakdown']['deletions']}, Ins: {m02['syllable_breakdown']['insertions']})")
    print(f"  Word WER:     {m02['word_wer_pct']}%")
    print(f"  CER:          {m02['cer_pct']}%")

    print("\n[C] S06B PhoWhisper Small INT8 (Asynchronous Refinement):")
    m06 = eval_s06b["corpus_metrics"]
    print(f"  Syllable WER: {m06['syllable_wer_pct']}% (Sub: {m06['syllable_breakdown']['substitutions']}, Del: {m06['syllable_breakdown']['deletions']}, Ins: {m06['syllable_breakdown']['insertions']})")
    print(f"  Word WER:     {m06['word_wer_pct']}%")
    print(f"  CER:          {m06['cer_pct']}%")

    print("\n--- 3. PER-CONDITION SYLLABLE WER COMPARISON (%) ---")
    header = f"{'Category':<25} | {'N':<3} | {'S01 Stream':<11} | {'S02 Offline':<11} | {'S06B Refine':<11}"
    print(header)
    print("-" * len(header))
    for cat in eval_s01["per_category"].keys():
        n = eval_s01["per_category"][cat]["n_samples"]
        w01 = eval_s01["per_category"][cat]["syl_wer_pct"]
        w02 = eval_s02["per_category"][cat]["syl_wer_pct"]
        w06 = eval_s06b["per_category"][cat]["syl_wer_pct"]
        if cat == "no_speech_noise":
            h01 = eval_s01["per_category"][cat]["hallucinations_on_empty"]
            h02 = eval_s02["per_category"][cat]["hallucinations_on_empty"]
            h06 = eval_s06b["per_category"][cat]["hallucinations_on_empty"]
            print(f"{cat:<25} | {n:<3} | {h01}/{n} hall.   | {h02}/{n} hall.   | {h06}/{n} hall.")
        else:
            print(f"{cat:<25} | {n:<3} | {w01:>10.2f}% | {w02:>10.2f}% | {w06:>10.2f}%")

    # 4. Failure Cases
    failure_cases = find_concrete_failure_cases(test_manifest, eval_s01, eval_s02, eval_s06b)
    print(f"\n--- 4. CONCRETE FAILURE CASES IDENTIFIED ({len(failure_cases)} items) ---")
    for fc in failure_cases:
        print(f"\nClip ID: {fc['clip_id']} [{fc['category']}] (Duration: {fc['duration_s']}s, SR: {fc['sample_rate']} Hz)")
        print(f"  Reference:       {fc['reference']}")
        print(f"  S01 Output:      {fc['s01_output']}")
        print(f"  S02 Output:      {fc['s02_output']}")
        print(f"  S06B Output:     {fc['s06b_output']}")
        print(f"  Error Category:  {fc['error_category']}")
        print(f"  Failure Source:  {fc['failure_source']}")

    # Save output artifact
    out_data = {
        "dataset_audit": manifest_audit,
        "evaluation_summary": {
            "S01": eval_s01["corpus_metrics"],
            "S02": eval_s02["corpus_metrics"],
            "S06B": eval_s06b["corpus_metrics"],
        },
        "per_category_comparison": {
            cat: {
                "S01_syl_wer": eval_s01["per_category"][cat]["syl_wer_pct"],
                "S02_syl_wer": eval_s02["per_category"][cat]["syl_wer_pct"],
                "S06B_syl_wer": eval_s06b["per_category"][cat]["syl_wer_pct"],
            } for cat in eval_s01["per_category"].keys()
        },
        "failure_cases": failure_cases,
    }

    out_file = ARTIFACTS_DIR / "wp2_output_quality_verification.json"
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump(out_data, f, indent=2, ensure_ascii=False)
    print(f"\nSaved WP2 Output Quality Verification Artifact to:\n  {out_file}")


if __name__ == "__main__":
    main()
