"""D1 canonical selection and read-only reconciliation of an atomic D2 snapshot."""

import argparse
import collections
import csv
import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

from apps.dataset_review.catalog import Catalog, digest, fingerprint, jsonl


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2)+"\n", encoding="utf-8")


def exclusion_reasons(row):
    reasons = []
    if row.get("decision") != "CONDITIONALLY_USABLE":
        reasons.append("D1_"+row.get("decision", "NOT_VERIFIED"))
    flags = set(row.get("warnings", []))
    for flag in ("SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES", "PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS",
                 "FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS", "NO_SPEECH_LABEL_REQUIRES_LISTENING", "INLINE_NOISE_MARKER"):
        if flag in flags:
            reasons.append(flag)
    if row.get("audio", {}).get("peak") == 0 or row.get("audio", {}).get("rms") == 0:
        reasons.append("D1_ZERO_SIGNAL")
    return reasons


def review_identity(review, live):
    reasons = []
    if review["verdict"] != "MATCH":
        reasons.append("VERDICT_"+review["verdict"]+"_NOT_GROUND_TRUTH")
    if live["audio_error"] or live["audio_sha256"] != review["source_audio_sha256"]:
        reasons.append("AUDIO_IDENTITY_MISMATCH")
    if live["reference_hash"] != review["reference_hash"] or live["context_hash"] != review["context_hash"]:
        reasons.append("STALE_REFERENCE_OR_CONTEXT")
    selected = next((r for r in live["references"] if r["key"] == review.get("selected_reference_key")), None)
    if not selected or selected.get("text_sha256") != review.get("selected_reference_sha256"):
        reasons.append("SELECTED_REFERENCE_IDENTITY_MISMATCH")
    return reasons, selected


def stratum(row, reference):
    duration = row["audio"].get("duration_s", 0)
    part = "Set001" if "Set001" in row["id"] else "Set002" if "Set002" in row["id"] else "other_partition"
    return "|".join([part, "short_lt2" if duration < 2 else "medium_2_5" if duration < 5 else "long_ge5",
                     str(row["audio"].get("sample_rate")),
                     "quality_indicator" if row["warnings"] else "no_indicator",
                     "ref_le5" if len(reference.split()) <= 5 else "ref_6_15" if len(reference.split()) <= 15 else "ref_gt15"])


def prepare_pcm(raw):
    first, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
    second, sr2 = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
    if sr != sr2 or first.shape != second.shape or not np.array_equal(first, second):
        raise ValueError("FRESH_PCM_DECODE_DISAGREEMENT")
    if len(first) == 0 or len(first)/sr > 90 or not np.isfinite(first).all():
        raise ValueError("INVALID_OR_TOO_LARGE_AUDIO")
    peak = float(np.max(np.abs(first)))
    waveform = first.mean(axis=1)
    divisor = math.gcd(sr, 16000)
    if sr != 16000:
        waveform = resample_poly(waveform, 16000//divisor, sr//divisor)
    clipped = int((np.abs(waveform) > 1).sum())
    audio = np.ascontiguousarray(np.clip(waveform, -1, 1), dtype=np.float32)
    return audio, {"source_sr": sr, "source_channels": first.shape[1], "source_peak": peak,
                   "fresh_decode_equal": True, "resampled_clipped_samples": clipped,
                   "resampled_clipped_ratio": clipped/max(1, len(audio)), "zero_signal": peak == 0}


def prepare(config_path):
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    out, d1 = Path(cfg["output"]), Path(cfg["d1_dir"])
    if (out/"manifest.jsonl").exists():
        raise ValueError("Preparation is versioned; existing manifest will not be overwritten")
    catalog = Catalog(d1, cfg["roots_config"])
    pool = {}
    exclusions = []
    for row in jsonl(d1/"audited_inventory.jsonl"):
        if row["kind"] == "metadata":
            if row["id"] == "pilot:pilot_manifest.csv":
                catalog.all_rows[row["id"]] = row
            continue
        if row["kind"] != "audio":
            continue
        if row.get("binary_canonical", row["id"]) != row["id"]:
            exclusions.append({"sample_id": row["id"], "sha256": row["sha256"], "reasons": ["EXACT_DUPLICATE_COPY"]})
            continue
        pool[row["id"]] = {k: row[k] for k in ("id", "root", "path", "dataset", "sha256", "decision", "audio", "warnings", "annotations")}
    original = catalog.scoped_read("test_data:transcriptAll.txt").decode("utf-8-sig").splitlines()
    pilot_meta = {r["excerpt_id"]: r for r in csv.DictReader(io.StringIO(catalog.scoped_read("pilot:pilot_manifest.csv").decode("utf-8-sig")))}

    def original_reference(row):
        for ref in row["annotations"]["references"]:
            if ref["source"] == "test_data:transcriptAll.txt":
                line = original[ref["line"]-1].split("|")
                if len(line) >= 3 and line[0].strip() == Path(row["path"]).name:
                    text = line[1].strip()
                    if digest(text.encode()) == ref["raw_text_sha256"]:
                        return text, {"source": ref["source"], "line": ref["line"], "raw_text_sha256": ref["raw_text_sha256"]}
        return None, None

    reviews = json.loads((out/"d2_records.json").read_text(encoding="utf-8"))
    reconciled, ready_a, special = [], [], {}
    reviewed_shas = set()
    for review in reviews:
        identity = review["sample_id"]
        row = pool.get(identity)
        if row is None:
            reconciled.append({"sample_id": identity, "accepted": False, "reasons": ["NOT_CURRENT_CANONICAL_AUDIO"]})
            continue
        live = catalog.item(digest(identity.encode()))
        identity_reasons, chosen = review_identity(review, live)
        reasons = identity_reasons+exclusion_reasons(row)
        reviewed_shas.add(row["sha256"])
        entry = {"sample_id": identity, "verdict": review["verdict"], "accepted": not reasons,
                 "reasons": reasons, "dataset": row["dataset"], "revision": review["revision"],
                 "reviewed_at": review["reviewed_at"], "selected_reference_key": review.get("selected_reference_key")}
        reconciled.append(entry)
        ref, location = original_reference(row)
        if not reasons and chosen and chosen["text"].strip():
            ready_a.append((row, chosen["text"], {"review": review, "selected_reference": chosen}, "A"))
        else:
            special[row["id"]] = (row, chosen["text"] if chosen and chosen.get("text") else ref,
                                   {"review": review, "exclusions": reasons, "original": location}, "C")
    # Capture unresolved D1 codec/PCM cases from the review queue as separate diagnostics.
    for identity in catalog.queue:
        row = pool[identity]
        if any(flag in row["warnings"] for flag in ("PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS", "FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS")):
            if row["sha256"] not in {r[0]["sha256"] for r in ready_a}:
                ref, location = original_reference(row)
                special.setdefault(identity, (row, ref, {"exclusions": exclusion_reasons(row), "original": location}, "C"))
    chosen_rows, used_shas, preparation_failures = [], set(), []
    (out/"audio16k").mkdir()

    def materialize(candidate):
        row, reference, provenance, tier = candidate
        if row["sha256"] in used_shas:
            return False
        try:
            catalog.all_rows[row["id"]] = row
            raw = catalog.scoped_read(row["id"])
            if digest(raw) != row["sha256"]:
                raise ValueError("SOURCE_SHA_CHANGED")
            try:
                audio, prep = prepare_pcm(raw)
            except ValueError:
                if tier != "C":
                    raise
                first, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
                if len(first) == 0 or len(first)/sr > 90 or not np.isfinite(first).all():
                    raise ValueError("INVALID_DIAGNOSTIC_AUDIO")
                divisor = math.gcd(sr, 16000)
                audio = np.ascontiguousarray(np.clip(resample_poly(first.mean(axis=1), 16000//divisor, sr//divisor), -1, 1), dtype=np.float32)
                prep = {"fresh_decode_equal": False, "zero_signal": not bool(np.any(audio)), "source_sr": sr,
                        "diagnostic_note": "Single frozen realization of unstable source; excluded from accuracy scoring"}
            if tier != "C" and (prep["zero_signal"] or not reference or reference.strip().casefold() == "-n"):
                raise ValueError("ZERO_SIGNAL_OR_UNSCORABLE_REFERENCE")
            pcm_sha = digest(audio.astype("<f4").tobytes())
            path = Path("audio16k")/(row["sha256"]+".npy")
            np.save(out/path, audio, allow_pickle=False)
            category = "FPT" if row["dataset"].startswith("FPT") else row["dataset"]
            group = pilot_meta.get(Path(row["path"]).stem.removesuffix("_clean"), {}).get("source_group_id")
            record = {"sample_id": row["id"], "source_audio_sha256": row["sha256"],
                      "reference": reference, "reference_sha256": digest(reference.encode()) if reference is not None else None,
                      "reference_provenance": provenance, "tier": tier, "category": category,
                      "scorable": tier in ("A", "B"), "stratum": stratum(row, reference or ""),
                      "pilot_source_group": group, "duration_s": len(audio)/16000,
                      "prepared_path": path.as_posix(), "prepared_sha256": pcm_sha,
                      "prepared_file_sha256": hashlib.file_digest((out/path).open("rb"), "sha256").hexdigest(),
                      "preprocessing": prep, "d1_warnings": row["warnings"], "d1_decision": row["decision"]}
            record["uid"] = fingerprint([record[k] for k in ("sample_id", "source_audio_sha256", "reference_sha256", "tier", "prepared_sha256")])
            chosen_rows.append(record)
            used_shas.add(row["sha256"])
            return True
        except Exception as exc:
            failure = {"sample_id": row["id"], "sha256": row["sha256"], "tier": tier,
                       "reasons": ["PREPARATION_FAILURE", type(exc).__name__, str(exc)]}
            exclusions.append(failure)
            preparation_failures.append(failure)
            return False

    for candidate in ready_a:
        materialize(candidate)
    strata = collections.defaultdict(list)
    for row in pool.values():
        if not row["dataset"].startswith("FPT"):
            continue
        reasons = exclusion_reasons(row)
        reference, location = original_reference(row)
        if not reference or reference.strip().casefold() == "-n":
            reasons.append("NO_USABLE_ORIGINAL_REFERENCE")
        if row["sha256"] in reviewed_shas:
            reasons.append("D2_REVIEWED_SEPARATE_TIER")
        if reasons:
            exclusions.append({"sample_id": row["id"], "sha256": row["sha256"], "reasons": reasons})
        else:
            strata[stratum(row, reference)].append((row, reference, location, "B"))
    for values in strata.values():
        values.sort(key=lambda c: fingerprint([cfg["seed"], c[0]["id"]]))
    candidate_counts = {key: len(values) for key, values in strata.items()}
    # Avoid selecting both sides of D1's conservative near-duplicate shortlist.
    neighbors = collections.defaultdict(set)
    for pair in jsonl(d1/"duplicates.jsonl"):
        if pair["kind"] == "near_candidate_energy_shape":
            a, b = pair["members"]
            neighbors[a].add(b)
            neighbors[b].add(a)
    selected_ids = {r["sample_id"] for r in chosen_rows}
    count_b = 0
    while count_b < cfg["target_b"] and any(strata.values()):
        for key in sorted(strata):
            if count_b >= cfg["target_b"]:
                break
            if not strata[key]:
                continue
            candidate = strata[key].pop(0)
            identity = candidate[0]["id"]
            if neighbors[identity] & selected_ids:
                exclusions.append({"sample_id": identity, "sha256": candidate[0]["sha256"], "reasons": ["NEAR_DUPLICATE_CANDIDATE_OF_SELECTED"]})
                continue
            if materialize(candidate):
                selected_ids.add(identity)
                count_b += 1
    for candidate in special.values():
        materialize(candidate)
    assert len(used_shas) == len(chosen_rows)
    with (out/"manifest.jsonl").open("w", encoding="utf-8") as handle:
        for row in chosen_rows:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True)+"\n")
    with (out/"exclusions.jsonl").open("w", encoding="utf-8") as handle:
        for row in exclusions:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True)+"\n")
    write_json(out/"d2_reconciliation.json", reconciled)
    write_json(out/"selection.json", {"target_b": cfg["target_b"], "selected_b": count_b,
        "tiers": dict(collections.Counter(r["tier"] for r in chosen_rows)),
        "categories_by_tier": {tier: dict(collections.Counter(r["category"] for r in chosen_rows if r["tier"] == tier)) for tier in ("A", "B", "C")},
        "candidate_strata": candidate_counts, "selected_strata": dict(collections.Counter(r["stratum"] for r in chosen_rows if r["tier"] == "B")),
        "preparation_failures": preparation_failures, "sampling_policy": "seeded round-robin strata; minimum rare-stratum coverage; not population-weighted",
        "unselected_eligible_by_stratum": {k: len(v) for k, v in strata.items()},
        "rights": "LICENSE_REVIEW_REQUIRED", "contamination": "S01/S02 confirmed FPT corpus exposure; file-level membership UNKNOWN"})
    print(json.dumps({"primary_b": count_b, "tiers": dict(collections.Counter(r["tier"] for r in chosen_rows)),
                      "reviews_reconciled": len(reconciled), "preparation_failures": len(preparation_failures)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    prepare(parser.parse_args().config)
