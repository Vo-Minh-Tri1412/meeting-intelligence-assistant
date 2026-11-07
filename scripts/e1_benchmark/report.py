"""Render this audited E1 run's narrative, without model inference."""

import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

from .metrics import aggregate
from .prepare import write_json
from .run import sha


def report(config_path):
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    out = Path(cfg["output"])
    # Narrative counts/observations below were audited for this immutable selection.
    # Refuse a different run rather than overwrite these reports with stale prose.
    if (cfg.get("run_id") != "20261106T103524Z" or cfg.get("seed") != 20261106 or
            sha(out/"manifest.jsonl") != "0d8195493736554c301f8d70f97741f8436d4cfd770359fc62cec92131f12a88"):
        raise SystemExit("Narrative renderer is specific to the audited E1 selection; use generic summarize for new runs and review a new report narrative")
    docs = Path("docs/asr_benchmark/e1")
    def read(name):
        return json.loads((out/name).read_text(encoding="utf-8"))

    ready, rows = read("final_readiness.json"), read("aggregate.json")
    if ready["decision"] != "PASS WITH LIMITATIONS":
        raise SystemExit("Full three-model report requires completed, scored genuine inference")
    scores = [json.loads(line) for line in (out/"scores.jsonl").open(encoding="utf-8")]
    manifest = {r["uid"]: r for r in (json.loads(line) for line in (out/"manifest.jsonl").open(encoding="utf-8"))}
    special = [json.loads(line) for line in (out/"special_diagnostics.jsonl").open(encoding="utf-8")]
    sensitivity = read("unique_reference_sensitivity.json")
    protection = read("protection_verification.json")
    if not protection["passed"]:
        raise SystemExit("Protection evidence must pass before final reporting")
    def pct(value):
        return f"{100*value:.2f}%" if value is not None else "N/A"

    def table(tier):
        lines = ["| Model | n | normalized WER | normalized CER | strict WER | strict CER | RTF | failures | peak RAM MiB | VRAM |",
                 "|---|---:|---:|---:|---:|---:|---:|---:|---:|---|"]
        for r in rows:
            if r["tier"] == tier:
                n, s = r["metrics"]["normalized"], r["metrics"]["strict"]
                lines.append(f"| {r['model']} | {r['scored_samples']} | {pct(n['wer']['rate'])} | {pct(n['cer']['rate'])} | "
                             f"{pct(s['wer']['rate'])} | {pct(s['cer']['rate'])} | {r['corpus_rtf']:.4f} | "
                             f"{pct(r['failure_or_not_run_rate'])} | {r['peak_ram_bytes']/2**20:.1f} | N/A CPU |")
        return "\n".join(lines)

    text = ["# E1 — Executive summary", "", "**PASS WITH LIMITATIONS — completed three-model diagnostic comparison.**", "",
            f"Run `{cfg['run_id']}`. Genuine inference: 1,041 clips/model, 3,123 full-run predictions, plus 3 smoke clips/model. "
            f"Scored rows: {ready['scored_rows']}; missing/inference/scoring failures: {ready['failure_or_missing_rows']}. "
            "Tier A/B/C remain separate; default production routes and existing architecture are preserved.", "",
            "## Tier A — reviewer-reported MATCH references (5 FPT clips)", "", table("A"), "",
            "Only five current MATCH records also meet D1 eligibility and exact identity checks. "
            "This small, manually selected group cannot certify model accuracy or ranking.", "",
            "## Tier B — provisional-reference FPT diagnostic (1,000 clips)", "", table("B"), "",
            "1.35983 hours; 34 observed strata; seed 20261106; rare-stratum round-robin, not population weighted. "
            "WER is whitespace syllable/token-oriented; CER excludes spaces. Strict/normalized definitions and runtime "
            "measurement boundaries are in README.md. No reference text is used to guide inference.", "",
            "Strict scores for S01/S02 are dominated by uppercase model output versus lowercase reference text. "
            "They are format-sensitive measurements and must not be read as approximately 100% acoustic recognition failure. "
            "Normalized scores preserve accents/digits; orthographic variants such as khỏe/khoẻ still count as errors.", "",
            "S01/S02 have FPT corpus-level training exposure; local file membership is UNKNOWN. "
            "PhoWhisper exposure may differ. These tables establish performance against selected supplied references, "
            "not a training-independent generalization winner or production acceptance.", "",
            "## Readiness and interpretation", "",
            "| Model | Actual mode | Full inference status |", "|---|---|---|"]
    for model, value in ready["models"].items():
        text.append(f"| {model} | {value['mode']} | {value['status']}: {value['successful']}/{value['predictions']} |")
    text += ["", "S01 is native stateful streaming chunk32, fed without wall-clock pacing; S02 is the existing "
             "INT8 offline transducer variant; PhoWhisper is the existing small CT2 INT8 offline variant. "
             "All use CPU/two threads and identical prepared 16 kHz float32 waveforms. This is not a new ASR architecture.", "",
             "38 actual D2 reviews were snapshotted read-only: 20 MATCH, 16 OTHER, 1 UNCERTAIN, 1 MISMATCH. "
             "Five are scored in A, zero in B, and 33 evaluated in C. Fifteen MATCH remain unscored because of D1 quarantine. "
             "The 14 selected-reference identity rejections include non-MATCH records without a selected answer; "
             "they are not 14 stale MATCH records.", "",
             "36 Tier C clips comprise 17 FPT, 8 clean-derived pilot and 11 mixed-derived pilot clips. "
             "They are unscored observations, including five zero-signal clips. Pilot transformations span four "
             "underlying source groups and are not independent utterances.", "",
             "**Verified no-speech finding:** on the five proven digital-zero inputs, S01 outputs are empty 5/5; "
             "S02 and PhoWhisper outputs are nonempty 5/5 each. S02 produces short words such as VÀ/TÔI/KHI; "
             "PhoWhisper produces full sentences. Exact source/input hashes and raw text are retained in "
             "zero_signal_examples.json. This demonstrates standalone backend hallucination on these inputs; "
             "it does not prove that the production VAD-gated pipeline forwards such inputs, nor close a broad no-speech audit.", "",
             f"Unique-reference sensitivity retains {sensitivity['policy']['unique_normalized_references']} B clips; "
             f"{sensitivity['policy']['repeated_reference_groups']} repeated-text groups, largest "
             f"{sensitivity['policy']['largest_group']}. Outcome-blind selection and results are in "
             "unique_reference_sensitivity.json. Byte deduplication and this sensitivity do not certify linguistic independence.", "",
             "Source preprocessing is explicit: mono, rational resampling and [-1,1] clamping; "
             "191 Tier B clips have 1,411 clamped resampled samples in total. Original audio/transcripts are untouched. "
             "None of the 62 D1 near-candidate edges has both endpoints in the scored set; the shortlist is not exhaustive.", "",
             "RAM is process peak, VRAM unavailable (CPU; CUDA devices=0). RTF measures unpaced compute and includes "
             "adapter finalization, not onset latency. Other desktop work and verification tests shared this host during "
             "parts of execution; CPU contention is uncontrolled. Model load timing includes hashing/imports. "
             "Do not treat small timing differences as controlled causal comparisons.", "",
             "Dataset/model rights remain LICENSE_REVIEW_REQUIRED; the existing Pho license metadata discrepancy "
             "is disclosed in README.md. No meeting-endurance, DER, speaker independence or production streaming claim is made.", "",
             "## Verification and source protection", "",
             f"Protected baseline: {protection['baseline_files_checked']} files unchanged. Fresh source rehash: "
             f"{protection['source_files_checked']}/{protection['expected_source_files']} unchanged, including original reference TXT. "
             "D2 reviews remain identical. Model assets and the isolated Pho copies match their recorded originals. "
             "External source hashes were collected during inference, not before phase start; this limited snapshot is labeled accordingly.", "",
             f"Branch `{protection['branch']}`, HEAD `{protection['head']}`, MERGE_HEAD `{protection['merge_head']}`. "
             f"Existing tracked status unchanged; final counts {protection['status_counts']}. No staging/commit/push/merge/reset/clean.", "",
             "See TEST_MATRIX.md and raw logs for synthetic/fixture, real-data, and genuine-model evidence separately. "
             "See MODEL_COMPARISON.md for intervals, edit counts, difficult strata and error examples. "
             "E1 ends here. Proposed next check: verify existing no-speech gating at the VAD→ASR integration boundary "
             "against these five observed failures, preserving the current VAD/ASR architecture. No follow-up implementation is started.", ""]
    (docs/"EXECUTIVE_SUMMARY.md").write_text("\n".join(text), encoding="utf-8")

    comparison = ["# E1 — Detailed comparison", "", "## Tier B counts and conditional clip-bootstrap intervals", "",
                  "| Model | word S/D/I/N | normalized WER 95% | normalized CER 95% | inference p50/p95/max s | audio s / inference s |",
                  "|---|---|---|---|---|---|"]
    for row in rows:
        if row["tier"] != "B":
            continue
        metric = row["metrics"]["normalized"]
        counts = metric["wer"]
        comparison.append(f"| {row['model']} | {'/'.join(str(counts[k]) for k in ['S','D','I','N'])} | "
                          f"{'–'.join(pct(v) for v in metric['uncertainty']['wer_95'])} | "
                          f"{'–'.join(pct(v) for v in metric['uncertainty']['cer_95'])} | "
                          f"{'/'.join(f'{row['latency_distribution_s'][k]:.3f}' for k in ['p50','p95','max'])} | "
                          f"{row['audio_seconds_per_inference_second']:.3f} |")
    comparison += ["", "Intervals condition on selected clips/reference validity, with 1,000 seeded resamples. "
                   "Speaker/session independence and reference accuracy are unverified. Strict counts, character edit counts, "
                   "Tier A intervals, per-clip rates, and all 34 strata are retained in aggregate.json, scores.jsonl and strata.json.", "",
                   "## Difficult-condition slices (Tier B)", "",
                   "D1 warning presence is an observed metadata flag, not an independently calibrated acoustic-quality rating.", "",
                   "| Model | Slice | n | normalized WER | normalized CER |", "|---|---|---:|---:|---:|"]
    breakdown = []
    for model in cfg["modes"]:
        for label, predicate in [("quality_indicator", lambda r: bool(r["d1_warnings"])),
                                 ("no_indicator", lambda r: not r["d1_warnings"]),
                                 ("duration_ge5_s", lambda r: r["duration_s"] >= 5),
                                 ("source_16k", lambda r: r["preprocessing"]["source_sr"] == 16000)]:
            selected = [r for r in scores if r["model"] == model and r["tier"] == "B" and predicate(manifest[r["uid"]])]
            metrics = aggregate([r["normalized"] for r in selected])
            breakdown.append({"model": model, "slice": label, "samples": len(selected), "normalized": metrics})
            comparison.append(f"| {model} | {label} | {len(selected)} | {pct(metrics['wer']['rate'])} | {pct(metrics['cer']['rate'])} |")
    write_json(out/"condition_breakdown.json", breakdown)
    comparison += ["", "These are overlapping descriptive slices; metadata and sampling confound causal interpretations.", "",
                   "## Outcome-blind unique-reference sensitivity", "",
                   "| Model | n | normalized WER | normalized CER |", "|---|---:|---:|---:|"]
    for row in sensitivity["results"]:
        comparison.append(f"| {row['model']} | {row['scored_samples']} | {pct(row['normalized']['wer']['rate'])} | {pct(row['normalized']['cer']['rate'])} |")
    comparison += ["", "## Pairwise transcript differences", ""]
    for row in read("model_differences.json"):
        comparison.append(f"- {row['left']} / {row['right']}, tier {row['tier']}: "
                          f"{row['different_normalized_outputs']}/{row['common_samples']} normalized transcripts differ.")
    comparison += ["", "## Tier C observations — no accuracy denominator", "",
                   "| Model | Category | n | nonempty outputs | zero-signal n / nonempty |", "|---|---|---:|---:|---|"]
    for model in cfg["modes"]:
        for category in sorted({r["category"] for r in special}):
            group = [r for r in special if r["model"] == model and r["category"] == category]
            zero = [r for r in group if r["zero_signal"]]
            comparison.append(f"| {model} | {category} | {len(group)} | {sum(r['nonempty_output'] for r in group)} | "
                              f"{len(zero)} / {sum(r['nonempty_output'] for r in zero)} |")
    comparison += ["", "Nonempty output on proven digital zero is a hallucination symptom. Nonempty output on other "
                   "quarantined/noise-labeled or mixed pilot clips cannot by itself establish hallucination without listening. "
                   "Raw transcripts are in each model's predictions JSONL, joined by sample ID.", "",
                   "## Error examples and frequent edits", ""]
    errors = read("error_analysis.json")
    for model in cfg["modes"]:
        edits = next(r["edits"] for r in errors["common_word_edits"] if r["model"] == model and r["tier"] == "B")
        comparison += [f"### {model}", "", f"Most frequent B token edits (operation, reference, hypothesis; count): `{edits[:8]}`", ""]
        by_operation = next(r["by_operation"] for r in errors["common_word_edits"] if r["model"] == model and r["tier"] == "B")
        for kind, label in (("S", "Substitutions"), ("D", "Deletions"), ("I", "Insertions")):
            comparison += [f"{label}: `{by_operation[kind][:5]}`", ""]
        for row in [r for r in errors["examples"] if r["model"] == model][:3]:
            comparison.append(f"- `{row['sample_id']}`: WER {pct(row['normalized_wer'])}; first edits `{row['first_edit_operations']}`.")
        comparison.append("")
    comparison += ["Examples are selected by descending normalized B WER, then stable sample ID; this is an error-focused "
                   "selection, not a random sample. Token edits can reflect ASR mistakes, numeral/punctuation conventions, "
                   "or provisional-reference defects; listening is needed to adjudicate.", ""]
    (docs/"MODEL_COMPARISON.md").write_text("\n".join(comparison), encoding="utf-8")
    resource = []
    for model, value in ready["models"].items():
        resource.append({"model": model, "mode": value["mode"], "load_s_including_hashing_imports": value["load_s"],
                         "full_worker_elapsed_s": value["elapsed_s"], "resources": value["resources_final"],
                         "first_in_process_inference_included": True, "system_caches_flushed": False})
    write_json(out/"latency_resources.json", {"worker": resource, "per_tier": rows,
               "config": read("resolved_runtime_config.json"), "warning": "CPU host contention uncontrolled; no onset latency measurement"})
    tests = ET.parse(docs/"TEST_RESULTS.xml").findall(".//testcase")
    print(json.dumps({"report": "written", "full_suite_cases": len(tests), "decision": ready["decision"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    report(parser.parse_args().config)
