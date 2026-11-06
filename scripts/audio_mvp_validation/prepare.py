"""Check data sufficiency before inference; preserve provenance of real-audio variants."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from apps.dataset_review.catalog import Catalog, jsonl
from scripts.e1_benchmark.prepare import prepare_pcm, write_json
from scripts.e1_benchmark.run import sha


def derive(audio, gain=1., prefix_samples=0):
    """Gain/zero-prefix only; no speech synthesis or invented acoustic timestamps."""
    if not 0 < gain <= 1 or prefix_samples < 0:
        raise ValueError("invalid controlled transformation")
    return np.concatenate((np.zeros(prefix_samples, np.float32), audio*gain)).astype(np.float32)


def prepare(output):
    out = Path(output).resolve()
    if (out/"cases.jsonl").exists():
        raise ValueError("Use a new versioned campaign; never overwrite preparation")
    baseline = json.loads((out/"baseline.json").read_text(encoding="utf-8"))
    e1 = Path(baseline["e1"])
    records = [json.loads(line) for line in (e1/"manifest.jsonl").open(encoding="utf-8")]
    positive = [r for r in records if r["tier"] == "A"]
    for r in positive:
        review = r["reference_provenance"]["review"]
        assert review in baseline["reviews"] and review["verdict"] == "MATCH"
        assert review["selected_reference_sha256"] == r["reference_sha256"]
    zero = [r for r in records if r["preprocessing"]["zero_signal"]]
    noise = [r for r in records if not r["preprocessing"]["zero_signal"] and
             "NO_SPEECH_LABEL_REQUIRES_LISTENING" in r["d1_warnings"]][:4]
    assert len(zero) == 5 and len(positive) == 5
    cases = []
    (out/"inputs").mkdir()

    def materialize(row, category, designation, *, gain=1., prefix=0, stage="E2", audio=None):
        if audio is None:
            path = e1/row["prepared_path"]
            assert sha(path) == row["prepared_file_sha256"]
            audio = np.load(path, allow_pickle=False)
        transformed = derive(audio, gain, prefix)
        if category == "digital_zero":
            assert np.count_nonzero(transformed) == 0
        key = f"{stage}_{len(cases):02d}_{category}"
        path = out/"inputs"/(key+".npy")
        np.save(path, transformed, allow_pickle=False)
        cases.append({"case_id": key, "stage": stage, "category": category,
            "source_id": row["sample_id"], "source_audio_sha256": row["source_audio_sha256"],
            "parent_prepared_sha256": row.get("prepared_sha256"), "reference": row.get("reference"),
            "reference_sha256": row.get("reference_sha256"), "designation": designation,
            "speech_time_ground_truth": "UNAVAILABLE", "speaker_time_ground_truth": "UNAVAILABLE",
            "gain": gain, "prefix_samples": prefix, "sample_rate": 16000,
            "duration_s": len(transformed)/16000, "input_path": str(path), "input_file_sha256": sha(path),
            "input_pcm_sha256": hashlib.sha256(transformed.astype("<f4").tobytes()).hexdigest(),
            "rms": float(np.sqrt(np.mean(transformed.astype(np.float64)**2))),
            "evidence": "Exact digital zero verified" if category == "digital_zero" else
            "D2 reviewer MATCH, exact source/reference identity; controlled gain/prefix preserves source content" if row["tier"] == "A" else
            "D1 candidate label only, acoustic truth UNVERIFIED; not an empty-output acceptance oracle"})

    for r in zero:
        materialize(r, "digital_zero", "PROVEN_NO_SPEECH")
    for r in noise:
        materialize(r, "noise_candidate", "UNVERIFIED_NO_SPEECH_CANDIDATE")
    for r in positive:
        materialize(r, "gain_derived_speech", "REVIEWER_MATCH_SPEECH_GAIN_DERIVED", gain=.05, prefix=11200)
    for r in positive:
        materialize(r, "source_eof", "REVIEWER_MATCH_SPEECH_EOF_DIAGNOSTIC")
    for r in positive[:4]:
        materialize(r, "ordinary_control", "REVIEWER_MATCH_SPEECH", prefix=11200)

    discovery = json.loads((out/"data_discovery.json").read_text(encoding="utf-8"))
    longest = discovery["longest_eligible"][0]
    catalog = Catalog("artifacts/dataset_audit/d1/full", "artifacts/dataset_audit/d1/local_roots.json")
    full = next(r for r in jsonl(catalog.audit_dir/"audited_inventory.jsonl") if r["id"] == longest["id"])
    catalog.all_rows[full["id"]] = full
    # Keep the existing catalog path/hash guards; only extend its local audited allowlist.
    raw = catalog.scoped_read(longest["id"])
    assert hashlib.sha256(raw).hexdigest() == longest["sha256"]
    audio, prep = prepare_pcm(raw)
    assert len(audio)/16000 <= 50 and not prep["zero_signal"]
    row = {"sample_id": longest["id"], "source_audio_sha256": longest["sha256"], "tier": "B"}
    materialize(row, "longest_eligible_real_clip", "PROVISIONAL_FPT_NO_MEETING_OR_SPEAKER_CERTIFICATION", stage="E4", audio=audio)
    gates = {
        "E2": {"authorize_inference": True, "cases": sum(c["stage"] == "E2" for c in cases),
               "zero_count": len(zero), "noise_candidate_count": len(noise),
               "limitation": "No certified natural quiet/noise corpus or phoneme/word onset-offset ground truth; controlled gains are not natural quiet recordings"},
        "E3": {"accuracy": "BLOCKED BY REFERENCE DATA", "authorize_additional_inference": False,
               "functional_diagnostic": "Reuse actual E2 diarizer/reconciliation traces; no separate multi-clip inference",
               "missing": "3 clips, 90–180 s each, 2–3 consenting speakers, return turns; human-verified speaker-time intervals, overlap and unknown regions; consent/source manifest"},
        "E4": {"meeting_acceptance": "BLOCKED BY SUITABLE CONVERSATION DATA", "authorize_inference": "one <=50s engine diagnostic only",
               "actual_duration_s": len(audio)/16000, "missing": "1–2 unstitched real conversations, 5–10 min, >=2 consenting speakers; transcript plus speaker-time/overlap reference and EOF last-utterance annotation"},
        "E5": {"source_found": True, "authorize_inference": "reuse E4 only; bounded existing component suite",
               "integration_gap": "Overlapping SP2 windows versus exactly-once continuous producer; legacy word-only port cannot carry untimed S02 full text. No interface/ownership migration authorized"},
    }
    write_json(out/"data_gates.json", gates)
    with (out/"cases.jsonl").open("w", encoding="utf-8") as handle:
        for row in cases:
            handle.write(json.dumps(row, ensure_ascii=False)+"\n")
    print(json.dumps({"cases": len(cases), "E2": gates["E2"]["cases"], "E3_extra_inference": 0,
                      "E4_seconds": gates["E4"]["actual_duration_s"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    prepare(parser.parse_args().output)
