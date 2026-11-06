"""Non-destructive audit behavior using tiny generated data, no ASR models."""

import importlib.util
import json
import sys
import unicodedata
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

spec = importlib.util.spec_from_file_location("d1_auditor", Path(__file__).resolve().parents[2]/
                                            "scripts/audit_datasets_d1.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture(tmp_path):
    root=tmp_path/"source"
    root.mkdir()
    audio=np.sin(np.arange(1600)*.1).astype(np.float32)*.1
    path=root/"FPTOpenSpeechData_fixture.wav"
    sf.write(path,audio,16000)
    (root/"copy.wav").write_bytes(path.read_bytes())
    (root/"broken.wav").write_bytes(b"RIFFbroken audio")
    (root/"unlabeled.wav").write_bytes(path.read_bytes()+b"trailing")
    text=unicodedata.normalize("NFD","xin chào")
    (root/"transcriptAll.txt").write_text(f"{path.name}|{text}|0.0-0.1\nmissing.wav|label|0-1\n",encoding="utf-8")
    (root/"manifest.jsonl").write_text(json.dumps({"sample_id":"m1","audio_path":"missing.wav",
        "reference_text":"label","split":"test"})+"\n",encoding="utf-8")
    (root/"invalid.csv").write_text("excerpt_id,start_time_s,end_time_s,label\nunknown,2,1,SPEECH\n",encoding="utf-8")
    return root


def run(tmp_path,root):
    return module.audit({"roots":{"test_data":str(root)},"review_target":4,"seed":19},tmp_path/"out",workers=2)


def test_d1_corrupt_missing_unicode_annotations_and_duplicates(tmp_path):
    root=fixture(tmp_path)
    before={p.name:module.sha_file(p) for p in root.iterdir()}
    summary=run(tmp_path,root)
    rows=[json.loads(s) for s in (tmp_path/"out/inventory.jsonl").read_text(encoding="utf-8").splitlines()]
    byname={Path(r["path"]).name:r for r in rows}
    assert byname["broken.wav"]["audio"]["status"]=="invalid"
    assert "NON_NFC_TEXT" in byname["FPTOpenSpeechData_fixture.wav"]["warnings"]
    assert byname["copy.wav"]["binary_canonical"]=="test_data:FPTOpenSpeechData_fixture.wav"
    annotations=[json.loads(s) for s in (tmp_path/"out/annotations.jsonl").read_text(encoding="utf-8").splitlines()]
    assert any("REFERENCE_FILE_MISSING" in r["issues"] for r in annotations)
    assert any("INVALID_INTERVAL" in r["issues"] for r in annotations)
    assert summary["source_state_after_audit"]["files_changed_size_or_mtime"]==0
    assert before=={p.name:module.sha_file(p) for p in root.iterdir()}


def test_d1_deterministic_inventory_and_safe_incremental_decode(tmp_path):
    root=fixture(tmp_path)
    first=run(tmp_path,root)
    inventory=(tmp_path/"out/inventory.jsonl").read_bytes()
    review=(tmp_path/"out/review_queue.jsonl").read_bytes()
    second=run(tmp_path,root)
    assert second["execution"]["decoded_new"]==0
    assert second["execution"]["decoded_cache_reused"]==first["execution"]["unique_audio_hashes"]
    assert inventory==(tmp_path/"out/inventory.jsonl").read_bytes()
    assert review==(tmp_path/"out/review_queue.jsonl").read_bytes()
    (root/"broken.wav").write_bytes(b"changed corrupt content")
    third=run(tmp_path,root)
    assert third["execution"]["decoded_new"]==1


def test_d1_refuses_output_inside_source_and_scoped_paths(tmp_path):
    root=fixture(tmp_path)
    with pytest.raises(ValueError,match="separate"):
        module.audit({"roots":{"r":str(root)}},root/"out")
    target,issue=module.resolve_reference("../../outside.wav",root/"manifest.jsonl","r",{"r":root},{})
    assert target is None and issue=="REFERENCE_OUTSIDE_DECLARED_SCOPE"


def test_d1_no_text_self_validation_or_invented_speaker(tmp_path):
    root=fixture(tmp_path)
    run(tmp_path,root)
    rows=[json.loads(s) for s in (tmp_path/"out/inventory.jsonl").read_text(encoding="utf-8").splitlines()]
    assert all(r["annotations"]["content_accuracy"]=="NOT_VERIFIED" for r in rows)
    assert not any(r["annotations"]["speaker_annotation_available"] for r in rows)
    assert not any(r["decision"]=="ACCEPTED_FOR_CONTROLLED_EVALUATION" for r in rows)


def test_d1_structural_timing_and_strict_encoding(tmp_path):
    assert module.interval_issues(-1,2)==["INVALID_INTERVAL"]
    assert module.interval_issues(0,2,1)==["INTERVAL_OUT_OF_AUDIO"]
    path=tmp_path/"bad.txt"
    path.write_bytes(b"\xff\x80\xaa")
    with pytest.raises(UnicodeError):
        module.read_text(path)


def load_script(name):
    location = Path(__file__).resolve().parents[2]/"scripts"/(name+".py")
    definition = importlib.util.spec_from_file_location(name, location)
    loaded = importlib.util.module_from_spec(definition)
    sys.modules["audit_datasets_d1"] = module
    definition.loader.exec_module(loaded)
    return loaded


def test_d1_serial_decoder_reports_failure_and_success(tmp_path):
    root = fixture(tmp_path)
    decoder = load_script("verify_decoder_diagnostics_d1")
    assert decoder.diagnostic(root/"broken.wav")["status"] == "DECODE_EXCEPTION"
    result = decoder.diagnostic(root/"copy.wav")
    assert result["status"] == "NO_DIAGNOSTICS_OBSERVED"
    assert result["decoded_samples"] == 1600


def test_d1_finalizer_quarantines_codec_warnings_without_accepting_labels(tmp_path):
    root = fixture(tmp_path)
    transcript = root/"transcriptAll.txt"
    transcript.write_text(transcript.read_text(encoding="utf-8")+"copy.wav|different words|0.0-0.1\n",encoding="utf-8")
    run(tmp_path, root)
    directory = tmp_path/"out"
    records = list(load_script("finalize_dataset_audit_d1").read_jsonl(directory/"inventory.jsonl"))
    identity = next(r for r in records if r["path"] == "FPTOpenSpeechData_fixture.wav")
    (directory/"decoder_diagnostics.jsonl").write_text(json.dumps({
        "sha256": identity["sha256"], "status": "RECOVERED_WITH_CODEC_DIAGNOSTICS",
        "diagnostic_count": 1})+"\n", encoding="utf-8")
    finalizer = load_script("finalize_dataset_audit_d1")
    result = finalizer.finalize(directory)
    rows = {r["id"]: r for r in finalizer.read_jsonl(directory/"audited_inventory.jsonl")}
    assert rows[identity["id"]]["decision"] == "QUARANTINED"
    assert rows[identity["id"]]["technical_category"] == "TECHNICALLY_VALID_BUT_SUSPICIOUS"
    assert result["approved_scored_samples"] == 0
    assert result["conflicting_binary_transcript_groups"] == 1
    review = list(finalizer.read_jsonl(directory/"audited_review_queue.jsonl"))
    assert len(next(r for r in review if r["id"]==identity["id"])["conflicting_reference_locations"]) == 2
    assert not any(r["decision"] == "ACCEPTED_FOR_CONTROLLED_EVALUATION" for r in rows.values())
    assert all(r["approved_scored_samples"] == 0 for r in json.loads((directory/"case_coverage.json").read_text()))


def test_d1_detects_identical_audio_across_manifest_splits(tmp_path):
    root = fixture(tmp_path)
    rows = [{"sample_id": "sample_"+split, "audio_path": "copy.wav", "split": split,
             "reference_text": "label"} for split in ("dev", "test")]
    (root/"manifest.jsonl").write_text("\n".join(json.dumps(r) for r in rows)+"\n", encoding="utf-8")
    run(tmp_path, root)
    directory = tmp_path/"out"
    (directory/"decoder_diagnostics.jsonl").write_text("", encoding="utf-8")
    finalizer = load_script("finalize_dataset_audit_d1")
    finalizer.finalize(directory)
    split = json.loads((directory/"final_split_audit.json").read_text())
    assert len(split["exact_audio_cross_split"]) == 1
    assert split["exact_audio_cross_split"][0]["splits"] == ["dev", "test"]


def test_d1_negative_utterance_time_and_malformed_rttm_do_not_abort(tmp_path):
    root = fixture(tmp_path)
    (root/"transcriptAll.txt").write_text("FPTOpenSpeechData_fixture.wav|label|-1-0.1\n", encoding="utf-8")
    (root/"broken.rttm").write_text("SPEAKER incomplete\n", encoding="utf-8")
    summary = run(tmp_path, root)
    records = [json.loads(s) for s in (tmp_path/"out/annotations.jsonl").read_text().splitlines()]
    assert any(r.get("start_s") == -1 and "INVALID_INTERVAL" in r["issues"] for r in records)
    assert any(r["status"] == "invalid_or_unsupported_annotation" for r in summary["table_audit"])


def test_d1_windows_reparse_directory_is_inventory_only(monkeypatch, tmp_path):
    calls = []
    entry = SimpleNamespace(name="junction", path=str(tmp_path/"junction"),
        stat=lambda **_: SimpleNamespace(st_size=0, st_mtime_ns=0, st_nlink=1, st_file_attributes=1024),
        is_symlink=lambda: False, is_dir=lambda **_: True)
    def scan(path):
        calls.append(path)
        return [entry]
    monkeypatch.setattr(module.os, "scandir", scan)
    rows = list(module.discover({"root": tmp_path}))
    assert calls == [tmp_path]
    assert rows[0]["kind"] == "link"
    assert rows[0]["id"] == "root:junction"


def test_d1_multi_interval_exponents_and_segment_duration_are_not_corrupt(tmp_path):
    assert module.utterance_intervals("6.93889e-17-0.02 0.03-1e-1") == [[6.93889e-17, .02], [.03, .1]]
    root = fixture(tmp_path)
    (root/"segments.csv").write_text("audio_path,start_time_s,end_time_s,duration_s\ncopy.wav,0.01,0.03,0.02\n",encoding="utf-8")
    run(tmp_path, root)
    rows = [json.loads(s) for s in (tmp_path/"out/annotations.jsonl").read_text().splitlines()]
    segment = next(r for r in rows if r["source"].endswith("segments.csv"))
    assert "MANIFEST_DURATION_MISMATCH" not in segment["issues"]
    assert segment["declared_segment_duration_s"] == .02


def test_d1_cache_replay_does_not_hide_historical_pcm_disagreement(tmp_path):
    import sqlite3
    root = fixture(tmp_path)
    run(tmp_path,root)
    directory = tmp_path/"out"
    db = sqlite3.connect(directory/"audit.sqlite")
    sha, version, raw = db.execute("SELECT sha,version,result FROM decode_cache WHERE json_extract(result,'$.status')='decoded' LIMIT 1").fetchone()
    altered = json.loads(raw)
    altered["decoded_sha256"] = "different_historical_PCM_hash"
    db.execute("INSERT INTO decode_cache VALUES(?,?,?)",(sha, version+"_older", json.dumps(altered)))
    db.commit()
    db.close()
    result = load_script("verify_decoder_diagnostics_d1").repeatability(directory)
    assert len(result["files"]) == 1
    assert result["files"][0]["fresh_serial_consistent"]
    assert result["files"][0]["source_sha_matches_before_after"]
    (directory/"decoder_diagnostics.jsonl").write_text("",encoding="utf-8")
    finalizer = load_script("finalize_dataset_audit_d1")
    finalizer.finalize(directory)
    canonical = next(r for r in finalizer.read_jsonl(directory/"audited_inventory.jsonl")
        if r["sha256"]==sha and r.get("binary_canonical",r["id"])==r["id"])
    assert canonical["decision"] == "QUARANTINED"
