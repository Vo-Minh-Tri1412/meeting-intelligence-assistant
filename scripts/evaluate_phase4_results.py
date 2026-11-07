"""Offline scoring of existing, explicitly sourced runtime JSONL traces.

No model loading/download/inference changes. Missing labels/timestamps/resources
are NOT VERIFIED. This scorer does not certify supplied execution provenance.
"""

import argparse
import json
import math
import unicodedata
from pathlib import Path

from meeting_audio.application.benchmark import compute_der, compute_optimal_speaker_mapping


def edit_count(reference, hypothesis):
    row = list(range(len(hypothesis)+1))
    for i, ref in enumerate(reference, 1):
        previous, row[0] = row[0], i
        for j, hyp in enumerate(hypothesis, 1):
            old = row[j]
            row[j] = min(row[j]+1, row[j-1]+1, previous+(ref != hyp))
            previous = old
    return row[-1]


def text_counts(reference, hypothesis):
    if not isinstance(reference, str) or not isinstance(hypothesis, str):
        raise ValueError("reference/hypothesis text must be strings")
    def normalize(text):
        return " ".join(unicodedata.normalize("NFC", text).lower().split())
    ref, hyp = normalize(reference), normalize(hypothesis)
    return {"word_edits": edit_count(ref.split(), hyp.split()), "reference_words": len(ref.split()),
            "character_edits": edit_count(ref, hyp), "reference_characters": len(ref)}


def turns(values, reference=False):
    result = []
    for turn in values:
        start, end, speaker = turn["start_ms"], turn["end_ms"], turn.get("speaker")
        if (isinstance(start, bool) or isinstance(end, bool) or not isinstance(start, int)
                or not isinstance(end, int) or not 0 <= start < end):
            raise ValueError("turn bounds must be positive intervals in integer milliseconds")
        if speaker is not None and (not isinstance(speaker, str) or not speaker.strip()):
            raise ValueError("speaker must be a nonblank string or null")
        if reference and speaker is None:
            raise ValueError("unknown reference speaker cannot be labeled DER ground truth")
        result.append((start, end, speaker))
    return result


def speaker_metrics(reference, hypothesis):
    ref = None if reference is None else turns(reference, reference=True)
    hyp = turns(hypothesis)
    boundaries = sorted({t for start, end, _ in (ref or [])+hyp for t in (start, end)})
    named = [(s, e, p) for s, e, p in hyp if p is not None]
    if ref is not None and max(len({p for _, _, p in ref}), len({p for _, _, p in named})) > 8:
        raise ValueError("more than 8 speaker labels: use an independently validated scalable scorer")
    mapping = {} if ref is None else compute_optimal_speaker_mapping(ref, named)
    # Tuple tags keep unmatched/unknown IDs disjoint from reference strings.
    mapped = [(s, e, mapping.get(p, ("unmatched", p)) if p is not None else ("unknown",))
              for s, e, p in hyp]
    unknown_ms = hyp_ms = wrong_named_ms = named_ms = 0
    for left, right in zip(boundaries, boundaries[1:]):
        raw = {p for s, e, p in hyp if s <= left and e >= right}
        actual = {p for s, e, p in (ref or []) if s <= left and e >= right}
        labels = {mapping.get(p, ("unmatched", p)) for p in raw if p is not None}
        duration = right-left
        hyp_ms += duration*len(raw)
        unknown_ms += duration*(None in raw)
        named_ms += duration*len(labels)
        if ref is not None:
            wrong_named_ms += duration*len(labels-actual)
    scored_ref = ref is not None and sum(e-s for s, e, _ in ref) > 0
    return {"der": compute_der(ref, mapped, collar_ms=0) if scored_ref else None,
            "unknown_speaker_time_rate": None if not hyp_ms else unknown_ms/hyp_ms,
            "false_named_speaker_time_rate": None if ref is None or not named_ms else wrong_named_ms/named_ms,
            "speaker_label_mapping": mapping, "collar_ms": 0, "overlap_scored": True,
            "der_status": "COMPUTED FROM SUPPLIED LABELS" if scored_ref else "NOT VERIFIED: no reference speaker-time"}


def score(records):
    seen, samples = set(), []
    for record in records:
        identity = record["sample_id"]
        if identity in seen:
            raise ValueError("duplicate evaluation sample_id")
        seen.add(identity)
        rate = record["sample_rate"]
        if isinstance(rate, bool) or rate not in (8000, 16000):
            raise ValueError("evaluation must explicitly identify 8/16 kHz source rate")
        out = {"sample_id": identity, "sample_rate": rate,
               "execution": record.get("execution", "NOT VERIFIED"),
               "model_artifacts": record.get("model_artifacts", []),
               "recovery_events": record.get("recovery_events", [])}
        reference = record.get("reference_text")
        if reference is not None:
            counts = text_counts(reference, record["hypothesis_text"])
            out.update(counts)
            out["wer"] = None if counts["reference_words"] == 0 else counts["word_edits"]/counts["reference_words"]
            out["cer"] = None if counts["reference_characters"] == 0 else counts["character_edits"]/counts["reference_characters"]
        else:
            out.update(wer=None, cer=None, text_status="NOT VERIFIED: reference text absent")
        out.update(speaker_metrics(record.get("reference_turns"), record.get("hypothesis_turns", [])))
        timing = record.get("timing", {})
        onset = timing.get("speech_onset_monotonic_ns")
        for event in ("first_partial", "final"):
            end = timing.get(event+"_monotonic_ns")
            latency = None
            if onset is not None and end is not None:
                if (isinstance(onset, bool) or isinstance(end, bool)
                        or not isinstance(onset, int) or not isinstance(end, int) or end < onset):
                    raise ValueError("latency needs ordered integer timestamps on the same monotonic clock")
                latency = (end-onset)/1e6
            out[event+"_latency_ms"] = latency
        out["resources"] = {}
        for name in ("peak_rss_bytes", "cpu_time_ms", "peak_gpu_bytes"):
            value = record.get("resources", {}).get(name)
            if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))
                                      or not math.isfinite(value) or value < 0):
                raise ValueError("resource measurement must be finite and nonnegative")
            out["resources"][name] = value
        samples.append(out)
    groups = {}
    for rate in (8000, 16000):
        labeled = [s for s in samples if s["sample_rate"] == rate and "word_edits" in s]
        words = sum(s["reference_words"] for s in labeled)
        chars = sum(s["reference_characters"] for s in labeled)
        groups[str(rate)] = {"labeled_samples": len(labeled),
            "wer": None if not words else sum(s["word_edits"] for s in labeled)/words,
            "cer": None if not chars else sum(s["character_edits"] for s in labeled)/chars}
    return {"provenance_status": "Model execution NOT VERIFIED by this offline scorer",
            "normalization": "NFC, lowercase, whitespace collapsed; CER includes normalized spaces; punctuation kept",
            "der_protocol": "existing project scorer, optimal named-label mapping, 0ms collar, overlap included; unknown never mapped",
            "groups": groups, "samples": samples}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    result = score([json.loads(line) for line in args.results.read_text(encoding="utf-8").splitlines()
                    if line.strip()])
    output = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.write_text(output+"\n", encoding="utf-8")
    else:
        print(output)
