"""Evidence overlays/coverage for D1 outputs. No source data changes or inference.

The primary inventory is retained; audited_inventory.jsonl is the final view
combining file-scoped codec diagnostics, annotation conflicts and provenance.
"""

import argparse
import collections
import csv
import hashlib
import json
from pathlib import Path


def read_jsonl(path):
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


def write_json(path, value):
    path.write_text(json.dumps(value,ensure_ascii=False,sort_keys=True,indent=2)+"\n",encoding="utf-8")


def finalize(directory):
    summary=json.loads((directory/"summary.json").read_text(encoding="utf-8"))
    diagnostics={r["sha256"]:r for r in read_jsonl(directory/"decoder_diagnostics.jsonl")}
    repeat_path=directory/"decode_repeatability.json"
    repeat_data=json.loads(repeat_path.read_text(encoding="utf-8")) if repeat_path.exists() else {"files":[]}
    unstable={r["sha256"] for r in repeat_data["files"]}
    annotations=list(read_jsonl(directory/"annotations.jsonl"))
    labels=collections.defaultdict(set)
    label_locations=collections.defaultdict(list)
    memberships=collections.defaultdict(set)
    decoded_memberships=collections.defaultdict(set)
    base=list(read_jsonl(directory/"inventory.jsonl"))
    by_id={row["id"]:row for row in base}
    for row in annotations:
        if row.get("target") and row.get("filename") and row.get("comparison_sha256"):
            sha=by_id[row["target"]].get("sha256")
            labels[sha].add(row["comparison_sha256"])
            label_locations[sha].append({key:row[key] for key in ("source","line","target","comparison_sha256")})
        if row.get("target") and row.get("split"):
            memberships[by_id[row["target"]].get("sha256")].add(row["split"])
            pcm=by_id[row["target"]].get("audio",{}).get("decoded_sha256")
            if pcm:
                decoded_memberships[pcm].add(row["split"])
    conflicting={sha for sha,values in labels.items() if len(values)>1}
    rows=[]
    counts=collections.Counter()
    warnings=collections.Counter()
    for row in base:
        row["codec_diagnostics"]=diagnostics.get(row.get("sha256"),{"status":"NOT_APPLICABLE_OR_UNAVAILABLE"})
        status=row.get("audio",{}).get("status")
        if row.get("sha256") in conflicting:
            row["warnings"].append("SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES")
            row["conflicting_reference_locations"]=label_locations[row["sha256"]]
        if row["codec_diagnostics"].get("diagnostic_count",0):
            row["warnings"].append("FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS")
        if row.get("sha256") in unstable:
            row["warnings"].append("PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS")
        splits=memberships.get(row.get("sha256"),set())
        if splits=={"eval","test"}:
            row["warnings"].append("SPLIT_LABEL_NAMESPACE_DIFFERENCE_EVAL_TEST")
        elif len(splits)>1:
            row["warnings"].append("EXACT_AUDIO_CROSS_SPLIT")
        pcm_splits=decoded_memberships.get(row.get("audio",{}).get("decoded_sha256"),set())
        if len(pcm_splits)>1 and pcm_splits!={"eval","test"}:
            row["warnings"].append("EXACT_DECODED_AUDIO_CROSS_SPLIT")
        row["warnings"]=sorted(set(row["warnings"]))
        if row["kind"]=="audio":
            row["technical_warnings"]=sorted(set(row["audio"].get("issues",[]))|{
                flag for flag in row["warnings"] if flag in ("FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS","NONSTANDARD_MEDIA_EXTENSION","PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS")})
            row["technical_category"]="TECHNICALLY_INVALID" if status=="invalid" else "UNABLE_TO_VERIFY" if status!="decoded" else (
                "TECHNICALLY_VALID_BUT_SUSPICIOUS" if row["technical_warnings"] else "TECHNICALLY_VALID_APPARENTLY_NORMAL")
            if row.get("binary_canonical",row["id"])==row["id"] and status=="decoded" and any(flag in row["warnings"] for flag in (
                "SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES","FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS","PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS","EXACT_AUDIO_CROSS_SPLIT","EXACT_DECODED_AUDIO_CROSS_SPLIT")):
                row["decision"]="QUARANTINED"
            row["decision_reasons"]=row["warnings"] or ["DECODED_AND_STRUCTURALLY_AUDITED_ONLY; LABEL_ACCURACY_AND_LOCAL_LICENSE_TRACE_NOT_INDEPENDENTLY_VERIFIED"]
            row["contamination"]={"S01_S02":"CONFIRMED_CORPUS_IN_TRAINING_BY_PUBLISHER; EXACT_LOCAL_FILE_MEMBERSHIP_UNKNOWN" if row["dataset"].startswith(("FPT","Pilot")) else "UNKNOWN",
                                  "PhoWhisper_Whisper":"UNKNOWN"}
        else:
            row["technical_category"]="METADATA_OR_LINK"
            row["decision_reasons"]=row["warnings"] or ["METADATA_NOT_INDEPENDENT_AUDIO_EVIDENCE"]
        counts[(row["dataset"],row["decision"])]+=1
        warnings.update(row["warnings"])
        rows.append(row)
    with (directory/"audited_inventory.jsonl").open("w",encoding="utf-8",newline="\n") as out:
        for row in rows:
            out.write(json.dumps(row,ensure_ascii=False,sort_keys=True)+"\n")
    with (directory/"readiness_decisions.jsonl").open("w",encoding="utf-8",newline="\n") as out:
        for row in rows:
            out.write(json.dumps({"id":row["id"],"dataset":row["dataset"],"decision":row["decision"],
                "reasons":row["decision_reasons"],"technical_category":row["technical_category"],
                "rights":row["rights"],"content_accuracy":"NOT_VERIFIED"},ensure_ascii=False,sort_keys=True)+"\n")
    dataset_decisions={}
    coverage=[]
    for dataset,original in summary["datasets"].items():
        all_audio=[r for r in rows if r["dataset"]==dataset and r["kind"]=="audio"]
        audio=[r for r in all_audio if r.get("binary_canonical",r["id"])==r["id"]]
        valid=[r for r in audio if r["audio"].get("status")=="decoded"]
        lexical=[r for r in valid if r["annotations"]["transcript_available"] and r["decision"]=="CONDITIONALLY_USABLE"
                 and not any(f in r["warnings"] for f in ("INLINE_NOISE_MARKER","NO_SPEECH_LABEL_REQUIRES_LISTENING","MISSING_TRANSCRIPT"))]
        timed=[r for r in valid if r["annotations"]["interval_records"]]
        native=[r for r in valid if r["audio"].get("sample_rate") in (8000,16000)]
        properties={"Vietnamese_ASR_lexical_accuracy":lexical,"VAD_robustness_structural_or_provisional":timed,
            "timestamp_projection_structural":timed,"diarization_DER":[],"overlap_speech_scored":[],
            "streaming_chunk_IO_native_8_16k":native,"batch_decode_IO":valid,
            "real_30_180_minute_meeting":[],"multi_speaker_conversation_scored":[],
            "noise_robustness_synthetic_only":valid if dataset=="Pilot_mixed_derived" else []}
        for case,values in properties.items():
            coverage.append({"dataset":dataset,"case_family":case,"conditional_candidate_samples":len(values),
                "conditional_candidate_duration_s":sum(r["audio"].get("duration_s",0) for r in values),
                "approved_scored_samples":0,"approved_scored_duration_s":0,
                "required_annotation":"speaker turns/overlap/human labels" if not values else "independent content/timing review and license trace",
                "confidence":"STRUCTURAL_ONLY_NOT_LABEL_ACCURACY" if values else "NOT_VERIFIED_OR_NOT_SUPPORTED_BY_ANNOTATIONS",
                "limitations":"No independent generalization for FPT-derived S01/S02 data; no human listening; no real meeting assembly inferred"})
        status="NOT_VERIFIED" if not valid else "CONDITIONALLY_USABLE"
        if valid and not any(r["decision"]=="CONDITIONALLY_USABLE" for r in valid) and any(r["decision"]=="QUARANTINED" for r in valid):
            status="QUARANTINED"
        if all_audio and all(r["audio"].get("status")=="invalid" for r in all_audio):
            status="EXCLUDED"
        dataset_decisions[dataset]={**original,"decision":status,
            "final_per_file_classifications":{decision:n for (group,decision),n in counts.items() if group==dataset},
            "readiness_dimensions":{"technical_integrity":"SEE_PER_FILE_FULL_DECODE_AND_SERIAL_DIAGNOSTICS",
                "annotation_completeness":"PARTIAL" if any(r["annotations"]["transcript_available"] for r in audio) else "NOT_VERIFIED",
                "annotation_trustworthiness":"NOT_INDEPENDENTLY_VERIFIED", "provenance_and_licensing":"LICENSE_REVIEW_REQUIRED",
                "contamination":"CONFIRMED_CORPUS_LEVEL_S01_S02; LOCAL_TRAINING_FILE_MEMBERSHIP_UNKNOWN" if dataset.startswith(("FPT","Pilot")) else "UNKNOWN",
                "evaluation_relevance":"CONDITIONAL_STRUCTURAL_TESTS_ONLY", "reproducibility":"CONTENT_HASH_AND_DECODE_CACHE",
                "speaker_session_independence":"UNKNOWN"},
            "next_step":"Human review of queued reference/audio pairs; obtain source/license receipt; use independent corpus for model generalization"}
    with (directory/"case_coverage.csv").open("w",encoding="utf-8",newline="") as handle:
        writer=csv.DictWriter(handle,fieldnames=list(coverage[0]))
        writer.writeheader()
        writer.writerows(coverage)
    write_json(directory/"case_coverage.json",coverage)
    write_json(directory/"readiness_by_dataset.json",dataset_decisions)
    unique_stats={}
    for dataset in summary["datasets"]:
        canonical=[r for r in rows if r["dataset"]==dataset and r["kind"]=="audio"
                   and r.get("binary_canonical",r["id"])==r["id"]]
        unique_stats[dataset]={"canonical_files":len(canonical),
            "sample_rates":dict(collections.Counter(str(r["audio"].get("sample_rate")) for r in canonical)),
            "channels":dict(collections.Counter(str(r["audio"].get("channels")) for r in canonical)),
            "transcript_present":sum(r["annotations"]["transcript_available"] for r in canonical),
            "transcript_absent":sum(not r["annotations"]["transcript_available"] for r in canonical),
            "speaker_annotation_present":sum(r["annotations"]["speaker_annotation_available"] for r in canonical),
            "decisions":dict(collections.Counter(r["decision"] for r in canonical)),
            "warnings":dict(collections.Counter(flag for r in canonical for flag in r["warnings"]))}
    write_json(directory/"audit_statistics.json",{
        "root_files":dict(collections.Counter(r["root"] for r in rows)),
        "format_counts":[{"dataset":d,"extension":e,"kind":k,"files":n}
            for (d,e,k),n in sorted(collections.Counter((r["dataset"],r.get("extension",""),r["kind"]) for r in rows).items())],
        "split_file_counts_nonexclusive":[{"dataset":d,"split_label":s,"files":n}
            for (d,s),n in sorted(collections.Counter((r["dataset"],s) for r in rows if r["kind"]=="audio" for s in r["splits"]).items())],
        "canonical_audio":unique_stats,
        "annotation_issues":dict(collections.Counter(flag for r in annotations for flag in r["issues"])),
        "original_utterance_rows":sum(r.get("type")=="utterance" for r in annotations),
        "source_annotation_counts":dict(collections.Counter(r["source"] for r in annotations)),
        "annotation_kind_counts":dict(collections.Counter(r.get("reference_kind",r.get("type")) for r in annotations))})
    split={**summary["split_audit"],"exact_audio_cross_split":[{"sha256":sha,"splits":sorted(v)} for sha,v in sorted(memberships.items()) if len(v)>1 and v!={"eval","test"}],
        "exact_decoded_audio_cross_split":[{"decoded_sha256":sha,"splits":sorted(v)} for sha,v in sorted(decoded_memberships.items()) if len(v)>1 and v!={"eval","test"}],
        "split_label_namespace_differences":[{"sha256":sha,"splits":sorted(v),
            "status":"EVAL_VS_TEST_NAMING_ACROSS_MANIFESTS; NOT_PROOF_OF_DEV_TEST_LEAKAGE; MAPPING_NEEDS_REVIEW"}
            for sha,v in sorted(memberships.items()) if v=={"eval","test"}],
        "shared_noise_source_dependency":{"source":"benchmark/run_vad_benchmark.py:collect_benchmark_materials",
            "files":["FPTOpenSpeechData_Set001_V0.1_008210.mp3","FPTOpenSpeechData_Set001_V0.1_010753.mp3","FPTOpenSpeechData_Set001_V0.1_011841.mp3"],
            "finding":"Pilot mixtures draw from shared source material; separate clean utterance groups do not establish speaker/noise independence"}}
    write_json(directory/"final_split_audit.json",split)
    findings=[{"id":r["id"],"warnings":r["warnings"],"decision":r["decision"],
               "technical_category":r["technical_category"]} for r in rows if r["warnings"]]
    with (directory/"final_integrity_findings.jsonl").open("w",encoding="utf-8",newline="\n") as out:
        for value in findings:
            out.write(json.dumps(value,ensure_ascii=False,sort_keys=True)+"\n")
    original_review=list(read_jsonl(directory/"review_queue.jsonl"))
    selected={r["id"]:r for r in original_review}
    mandatory=[]
    for row in rows:
        if row["kind"]!="audio" or row.get("binary_canonical",row["id"])!=row["id"]:
            continue
        reasons=set(row["warnings"])
        if ("FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS" in reasons or "PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS" in reasons or "SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES" in reasons or "Pilot" in row["dataset"]
                or "NO_SPEECH_LABEL_REQUIRES_LISTENING" in reasons or "011477.mp3" in row["path"]):
            mandatory.append(row["id"])
            selected[row["id"]]={"id":row["id"],"dataset":row["dataset"],"split":row["splits"],
                "duration_s":row["audio"].get("duration_s"),"transcript_references":row["annotations"]["references"],
                "selection_seed":summary["execution"]["seed"],"method":"STRUCTURAL_AND_SIGNAL_INSPECTION_ONLY",
                "listening_status":"PENDING_AUTHORIZED_HUMAN_REVIEW","content_accuracy":"NOT_VERIFIED"}
    mandatory=set(mandatory)
    target=max(summary["execution"]["review_target"],len(mandatory))
    ranked=sorted(selected, key=lambda identity:(identity not in mandatory,
        hashlib.sha256((str(summary["execution"]["seed"])+identity).encode()).hexdigest()))[:target]
    with (directory/"audited_review_queue.jsonl").open("w",encoding="utf-8",newline="\n") as out:
        for identity in sorted(ranked):
            item={**selected[identity],"warnings":by_id[identity]["warnings"],
                "conflicting_reference_locations":by_id[identity].get("conflicting_reference_locations",[]),
                "selection_reason":"mandatory_codec_label_conflict_pilot_or_noise" if identity in mandatory else "seeded_stratified_base"}
            out.write(json.dumps(item,ensure_ascii=False,sort_keys=True)+"\n")
    manifest_digest=hashlib.sha256()
    for row in rows:
        manifest_digest.update((row["id"]+"\0"+str(row.get("sha256"))+"\n").encode("utf-8"))
    result={"files":len(rows),"audio_files":sum(r["kind"]=="audio" for r in rows),
        "technical_categories":dict(collections.Counter(r["technical_category"] for r in rows if r["kind"]=="audio")),
        "file_decisions":dict(collections.Counter(r["decision"] for r in rows)),
        "warning_counts":dict(warnings),"conflicting_binary_transcript_groups":len(conflicting),
        "codec_diagnostics_unique":dict(collections.Counter(r["status"] for r in diagnostics.values())),
        "fresh_decode_disagreement_groups":len(unstable),
        "manifest_content_digest":manifest_digest.hexdigest(),"case_rows":len(coverage),
        "review_queue":len(ranked),"mandatory_review_samples":len(mandatory),"approved_scored_samples":0,
        "source_state_after_audit":summary["source_state_after_audit"]}
    write_json(directory/"final_summary.json",result)
    print(json.dumps(result,ensure_ascii=False,sort_keys=True),flush=True)
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-dir",type=Path,required=True)
    finalize(parser.parse_args().audit_dir)
