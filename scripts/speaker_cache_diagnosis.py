"""F2.2 cache-only diagnostics. No model loader, audio read, or production policy change."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from collections import Counter
from dataclasses import asdict
from pathlib import Path

import numpy as np

from meeting_audio.adapters.diarization.pyannote_adapter import _merge_adjacent_turns
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.speaker_turn import SpeakerEmbedding, SpeakerTurn
from scripts.diarization_interview import atoms, score


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")


def classify_window(start_s, end_s, reference):
    """Strict label-only purity; unknown support can never become clean by energy gating."""
    points = sorted(
        {start_s, end_s}
        | {max(start_s, min(end_s, r[k])) for r in reference for k in ("start_s", "end_s")}
    )
    durations = Counter(A=0.0, B=0.0, unannotated=0.0, overlap=0.0)
    for a, b in zip(points, points[1:]):
        active = {r["speaker_id"] for r in reference if r["start_s"] < b and r["end_s"] > a}
        for speaker in active:
            durations[speaker] += b - a
        durations["unannotated"] += (b - a) * (not active)
        durations["overlap"] += (b - a) * (len(active) > 1)
    if durations["A"] > 0 and durations["B"] > 0:
        purity = "mixed"
    elif durations["unannotated"] <= 1e-8 and durations["overlap"] == 0:
        purity = "clean_A" if durations["A"] > 0 else "clean_B"
    else:
        purity = "uncertain"
    short = [
        r["line"]
        for r in reference
        if r["end_s"] - r["start_s"] < 2 and r["start_s"] < end_s and r["end_s"] > start_s
    ]
    owners = [r["line"] for r in reference if r["start_s"] <= start_s and r["end_s"] >= end_s]
    return dict(
        purity=purity,
        **{k + "_s": v for k, v in durations.items()},
        short_rows=short,
        owner_lines=owners,
        full_window=end_s - start_s >= 1.9999,
    )


def distribution(values):
    values = np.asarray(values, dtype=float)
    if not len(values):
        return {"count": 0}
    return dict(
        count=len(values),
        **dict(
            zip(
                ["min", "p10", "p25", "median", "p75", "p90", "max"],
                np.quantile(values, [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]).tolist(),
            )
        ),
    )


def spaced_indices(rows, *, clean_only=True):
    selected, end = [], -1
    for i, row in enumerate(rows):
        if (
            row["present"]
            and row["full_window"]
            and row["start_ms"] >= end
            and (not clean_only or row["purity"].startswith("clean_"))
        ):
            selected.append(i)
            end = row["end_ms"]
    return selected


def pair_analysis(rows, vectors, indices):
    groups = {key: [] for key in ["AA", "BB", "AB", "same_gap10s", "different_reference_turn"]}
    examples = []
    for p, i in enumerate(indices):
        for j in indices[p + 1 :]:
            if rows[j]["start_ms"] < rows[i]["end_ms"]:
                continue  # Never use overlapping supports as an independent comparison.
            left, right = rows[i]["purity"][-1], rows[j]["purity"][-1]
            key = left + right if left == right else "AB"
            cosine = float(vectors[i] @ vectors[j])
            groups[key].append(cosine)
            if left == right:
                if rows[j]["start_ms"] - rows[i]["end_ms"] >= 10000:
                    groups["same_gap10s"].append(cosine)
                if set(rows[i]["owner_lines"]).isdisjoint(rows[j]["owner_lines"]):
                    groups["different_reference_turn"].append(cosine)
            examples.append(dict(i=i, j=j, kind=key, cosine=cosine))
    same = np.array(groups["AA"] + groups["BB"])
    cross = np.array(groups["AB"])
    # Descriptive pair-rank statistic, no fitted threshold or independent trial claim.
    ordered = np.sort(cross)
    auc = (
        float(
            np.mean(
                (
                    np.searchsorted(ordered, same, side="left")
                    + np.searchsorted(ordered, same, side="right")
                )
                / (2 * len(cross))
            )
        )
        if same.size and cross.size
        else None
    )
    return dict(
        window_count=len(indices),
        speaker_window_counts=dict(Counter(rows[i]["purity"] for i in indices)),
        distributions={k: distribution(v) for k, v in groups.items()},
        pair_rank_auc=auc,
        pairs_share_windows=True,
        independent_trial_count_not_claimed=True,
    ), examples


def replay(rows, vectors, mode="baseline"):
    """Reference-blind online replay; no purity/label field can affect assignment."""
    if mode not in ("baseline", "freeze", "disjoint_update"):
        raise ValueError("unsupported replay mode")
    registry = OnlineSpeakerRegistry()
    last_update_end = {}
    trace, results, states = [], [], []
    for i, (row, vector) in enumerate(zip(rows, vectors)):
        emb = (
            SpeakerEmbedding(vector, row["speech_duration_ms"], row["confidence"])
            if row["present"]
            else None
        )
        before = registry.get_clusters()
        similarities = registry.score_all(emb) if emb is not None else {}
        ranked = sorted(similarities.items(), key=lambda pair: pair[1], reverse=True)
        best = ranked[0][0] if ranked else None
        update = mode == "baseline" or (
            mode == "disjoint_update" and row["start_ms"] >= last_update_end.get(best, -1)
        )
        result = registry.assign(emb, update_centroid=update)
        after = registry.get_clusters()
        previous = {c.speaker_id: c for c in before}
        created = [c.speaker_id for c in after if c.speaker_id not in previous]
        updated = [
            c.speaker_id
            for c in after
            if c.speaker_id in previous
            and c.observation_count > previous[c.speaker_id].observation_count
        ]
        for speaker in created + updated:
            last_update_end[speaker] = row["end_ms"]
        changes = {
            c.speaker_id: float(np.linalg.norm(c.centroid - previous[c.speaker_id].centroid))
            for c in after
            if c.speaker_id in previous
        }
        trace.append(
            dict(
                index=i,
                start_ms=row["start_ms"],
                end_ms=row["end_ms"],
                similarities=similarities,
                best=ranked[0][1] if ranked else None,
                second=ranked[1][1] if len(ranked) > 1 else None,
                assigned=result.speaker_id,
                confidence=result.confidence,
                created=created,
                updated=updated,
                unknown=result.speaker_id is None,
                update_eligible=update,
                centroid_l2_change=changes,
                before=[
                    dict(id=c.speaker_id, count=c.observation_count, speech_ms=c.total_speech_ms)
                    for c in before
                ],
                after=[
                    dict(id=c.speaker_id, count=c.observation_count, speech_ms=c.total_speech_ms)
                    for c in after
                ],
            )
        )
        state = np.zeros((8, vectors.shape[1]), np.float32)
        for j, cluster in enumerate(after):
            state[j] = cluster.centroid
        states.append(state)
        results.append(result)
    return results, trace, np.stack(states)


def project(rows, results, *, centered=False):
    turns = []
    centers = [(r["start_ms"] + r["end_ms"]) // 2 for r in rows]
    for i, (r, result) in enumerate(zip(rows, results)):
        left, right = r["start_ms"], r["end_ms"]
        if centered:
            left = left if i == 0 else (centers[i - 1] + centers[i]) // 2
            right = right if i == len(rows) - 1 else (centers[i] + centers[i + 1]) // 2
        overlap = r["present"] and result.speaker_id is None
        if right > left and (centered or result.speaker_id is not None or overlap):
            turns.append(SpeakerTurn(left, right, result.speaker_id, result.confidence, overlap))
    return turns if centered else _merge_adjacent_turns(turns)


def speaker_metrics(reference, turns, scored):
    output = {s: Counter(correct_s=0.0, incorrect_s=0.0, unknown_s=0.0) for s in ("A", "B")}
    for a, b, refs, predicted in atoms(reference, turns):
        mapped = scored["mapping"].get(predicted)
        for speaker in refs:
            # Same overlap convention as F2.1: if one speaker is correct,
            # the second overlapping reference speaker is missing/unknown.
            key = (
                "unknown_s"
                if predicted is None or (len(refs) > 1 and mapped in refs and mapped != speaker)
                else "correct_s"
                if mapped == speaker
                else "incorrect_s"
            )
            output[speaker][key] += b - a
    return {k: dict(v) for k, v in output.items()}


def main(cache, output):
    cache, output = Path(cache), Path(output)
    if (output / "diagnosis.json").exists():
        raise FileExistsError("Use a new output directory; diagnosis already exists")
    output.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((cache / "OUTPUT_MANIFEST.json").read_text(encoding="utf8"))
    root = cache.resolve().parents[3]
    for record in manifest:
        path = root / record["path"]
        with path.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != record["sha256"]:
                raise ValueError("F2.1 manifest mismatch: " + record["path"])
    validation = json.loads((cache / "data_validation.json").read_text(encoding="utf8"))
    with Path(validation["labels"]).open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != validation["labels_sha256"]:
            raise ValueError("Human reference changed")
    reference = validation["valid_rows"]
    rows = json.loads((cache / "neural_embeddings.json").read_text(encoding="utf8"))
    vectors = np.load(cache / "neural_embeddings.npz", allow_pickle=False)["vectors"]
    assert vectors.shape == (len(rows), 256) and np.isfinite(vectors).all()
    for i, r in enumerate(rows):
        assert r["start_ms"] < r["end_ms"] and (i == 0 or r["start_ms"] > rows[i - 1]["start_ms"])
        assert (not r["present"]) or abs(float(np.linalg.norm(vectors[i])) - 1) < 1e-5
        r.update(classify_window(r["start_ms"] / 1000, r["end_ms"] / 1000, reference))
        r["index"] = i
    original = [SpeakerTurn(**r) for r in json.loads((cache / "neural_turns.json").read_text())]
    baseline_results, baseline_trace, baseline_states = replay(rows, vectors)
    replayed = project(rows, baseline_results)
    assert len(replayed) == len(original)
    for a, b in zip(replayed, original):
        assert (a.start_ms, a.end_ms, a.speaker_id, a.is_overlap) == (
            b.start_ms,
            b.end_ms,
            b.speaker_id,
            b.is_overlap,
        )
        assert abs(a.confidence - b.confidence) < 1e-7
    for r, trace in zip(rows, baseline_trace):
        r["original_window_cluster"] = trace["assigned"]
    write_json(output / "window_purity.json", rows)
    with (output / "window_purity.csv").open("w", encoding="utf8", newline="") as f:
        keys = [
            "index",
            "start_ms",
            "end_ms",
            "present",
            "confidence",
            "speech_duration_ms",
            "purity",
            "A_s",
            "B_s",
            "unannotated_s",
            "overlap_s",
            "short_rows",
            "original_window_cluster",
        ]
        writer = csv.DictWriter(f, fieldnames=keys)
        writer.writeheader()
        writer.writerows({k: r[k] for k in keys} for r in rows)
    clean = [
        i
        for i, r in enumerate(rows)
        if r["present"] and r["full_window"] and r["purity"].startswith("clean_")
    ]
    spaced = spaced_indices(rows)
    similarities = {}
    for label, indices in [("all_clean_disjoint_pairs", clean), ("nonoverlapping_subset", spaced)]:
        similarities[label], pairs = pair_analysis(rows, vectors, indices)
        write_json(output / (label + "_pairs.json"), pairs)
    # Compare mixed/uncertain vectors with clean reference prototypes: ORACLE only.
    prototypes = {
        s: np.mean(vectors[[i for i in clean if rows[i]["purity"] == "clean_" + s]], axis=0)
        for s in ("A", "B")
    }
    prototypes = {s: v / np.linalg.norm(v) for s, v in prototypes.items()}
    comparisons = {}
    for purity in ("clean_A", "clean_B", "mixed", "uncertain"):
        indices = [i for i, r in enumerate(rows) if r["present"] and r["purity"] == purity]
        comparisons[purity] = {
            s: distribution([float(vectors[i] @ p) for i in indices]) for s, p in prototypes.items()
        }
    inversions = []
    for i in spaced:
        same = [
            (float(vectors[i] @ vectors[j]), j)
            for j in spaced
            if j != i and rows[i]["purity"] == rows[j]["purity"]
        ]
        cross = [
            (float(vectors[i] @ vectors[j]), j)
            for j in spaced
            if rows[i]["purity"] != rows[j]["purity"]
        ]
        if same and cross:
            best_same, best_cross = max(same), max(cross)
            if best_cross[0] > best_same[0]:
                inversions.append(
                    dict(
                        index=i,
                        same_index=best_same[1],
                        cross_index=best_cross[1],
                        same_cosine=best_same[0],
                        cross_cosine=best_cross[0],
                    )
                )
    # Reference-guided leave-one-human-row-out discrimination probe, never assignment input.
    oracle = []
    for i in spaced:
        train = [
            j for j in spaced if set(rows[i]["owner_lines"]).isdisjoint(rows[j]["owner_lines"])
        ]
        centers = {
            s: [vectors[j] for j in train if rows[j]["purity"] == "clean_" + s] for s in ("A", "B")
        }
        if not all(centers.values()):
            continue
        centers = {s: np.mean(v, axis=0) for s, v in centers.items()}
        values = {s: float(vectors[i] @ (v / np.linalg.norm(v))) for s, v in centers.items()}
        predicted = max(values, key=values.get)
        oracle.append(
            dict(index=i, reference=rows[i]["purity"][-1], predicted=predicted, cosines=values)
        )
    write_json(
        output / "oracle_NOT_DEPLOYABLE.json",
        {
            "policy": "ORACLE / NOT DEPLOYABLE; reference-trained row-held-out centroids on one recording",
            "rows": oracle,
        },
    )
    transitions = []
    for left, right in zip(reference, reference[1:]):
        if left["speaker_id"] != right["speaker_id"] and left["end_s"] <= right["start_s"]:
            transitions.append((left["end_s"], right["start_s"]))
    short = []
    for r in reference:
        if r["end_s"] - r["start_s"] < 2:
            fractions = [
                max(
                    0, min(w["end_ms"] / 1000, r["end_s"]) - max(w["start_ms"] / 1000, r["start_s"])
                )
                / 2
                for w in rows
                if w["full_window"]
            ]
            short.append(
                dict(
                    line=r["line"],
                    duration_s=r["end_s"] - r["start_s"],
                    max_fraction=max(fractions),
                    can_exceed_half=max(fractions) > 0.5,
                )
            )
    configurations = {}
    for name in ("baseline", "freeze", "disjoint_update"):
        results, trace, states = (
            (baseline_results, baseline_trace, baseline_states)
            if name == "baseline"
            else replay(rows, vectors, name)
        )
        write_json(output / (name + "_trace.json"), trace)
        np.savez_compressed(output / (name + "_centroids.npz"), after=states)
        turns = project(rows, results)
        write_json(output / (name + "_turns.json"), [asdict(t) for t in turns])
        scored = score(reference, turns)
        scored["speaker_specific"] = speaker_metrics(reference, turns, scored)
        near = Counter(correct_s=0.0, incorrect_s=0.0, unknown_s=0.0)
        far = Counter(correct_s=0.0, incorrect_s=0.0, unknown_s=0.0)
        points = {
            t for a, b in transitions for t in (max(0, a - 1), min(validation["duration_s"], b + 1))
        }
        # Split scoring atoms at all near-transition region edges; do not score gaps.
        for a, b, refs, pred in atoms(reference, turns):
            split = sorted({a, b} | {p for p in points if a < p < b})
            for left, right in zip(split, split[1:]):
                target = (
                    near if any(left < y + 1 and right > x - 1 for x, y in transitions) else far
                )
                mapped = scored["mapping"].get(pred)
                d = right - left
                if pred is None:
                    target["unknown_s"] += d * len(refs)
                else:
                    target["correct_s" if mapped in refs else "incorrect_s"] += d
                    target["unknown_s"] += d * (len(refs) - 1)
        scored["transition_near"] = dict(near)
        scored["transition_far"] = dict(far)
        scored["updates"] = sum(bool(t["updated"]) for t in trace)
        scored["enrollments"] = sum(bool(t["created"]) for t in trace)
        scored["unknown_windows"] = sum(t["unknown"] for t in trace)
        configurations[name] = scored
    center = project(rows, baseline_results, centered=True)
    configurations["centered"] = score(reference, center)
    configurations["centered"]["speaker_specific"] = speaker_metrics(
        reference, center, configurations["centered"]
    )
    recorded = json.loads((cache / "cached_scores.json").read_text())["neural"]
    for key in ("correct_s", "incorrect_s", "unknown_s", "predicted_count"):
        assert abs(configurations["baseline"][key] - recorded["primary"][key]) < 1e-8
        assert abs(configurations["centered"][key] - recorded["centered_diagnostic"][key]) < 1e-8
    # Post-hoc clean evidence provenance by cluster, not reference-guided enrollment.
    first_clean = {}
    merges = []
    for r, t in zip(rows, baseline_trace):
        if r["present"] and r["purity"].startswith("clean_") and t["assigned"]:
            speaker = r["purity"][-1]
            cluster = t["assigned"]
            if cluster in first_clean and first_clean[cluster]["reference"] != speaker:
                merges.append(
                    dict(
                        index=r["index"],
                        start_ms=r["start_ms"],
                        reference=speaker,
                        assigned=cluster,
                        earliest_clean=first_clean[cluster],
                        similarity=t["similarities"].get(cluster),
                        updated=t["updated"],
                    )
                )
            else:
                first_clean.setdefault(
                    cluster, dict(index=r["index"], start_ms=r["start_ms"], reference=speaker)
                )
    summary = dict(
        new_neural_compute_calls=0,
        cache_manifest_verified=len(manifest),
        source_duration_s=validation["duration_s"],
        valid_reference_rows=len(reference),
        labeled_union_s=validation["labeled_union_s"],
        reference_speaker_seconds=validation["labeled_speaker_seconds"],
        present_windows=sum(r["present"] for r in rows),
        purity_counts=dict(Counter(r["purity"] for r in rows)),
        valid_purity_counts=dict(Counter(r["purity"] for r in rows if r["present"])),
        short_edge_windows=sum(bool(r["short_rows"]) for r in rows),
        overlap_windows=sum(r["overlap_s"] > 0 for r in rows),
        transition_crossing_windows=sum(
            any(r["start_ms"] / 1000 < x and r["end_ms"] / 1000 > y for x, y in transitions)
            for r in rows
        ),
        known_change_brackets=transitions,
        short_turns=short,
        similarities=similarities,
        prototype_similarity_ORACLE=comparisons,
        first_clean_cluster_evidence=first_clean,
        first_clean_merge=merges[0] if merges else None,
        clean_merge_windows=len(merges),
        oracle_correct=sum(r["reference"] == r["predicted"] for r in oracle),
        oracle_total=len(oracle),
        oracle_by_speaker={
            s: dict(
                total=sum(r["reference"] == s for r in oracle),
                correct=sum(r["reference"] == s and r["predicted"] == s for r in oracle),
            )
            for s in ("A", "B")
        },
        configurations=configurations,
    )
    summary["cross_nearest_beats_same_nearest"] = inversions
    summary["enrollment_events"] = [
        {**t, "reference_purity": rows[t["index"]]["purity"]}
        for t in baseline_trace
        if t["created"]
    ]
    last_end = {}
    overlapping_updates = 0
    for t in baseline_trace:
        for identity in t["created"] + t["updated"]:
            overlapping_updates += identity in t["updated"] and t["start_ms"] < last_end.get(
                identity, -1
            )
            last_end[identity] = t["end_ms"]
    summary["baseline_overlapping_updates"] = overlapping_updates
    summary["centroid_reference_probes_ORACLE"] = []
    for i in [t["index"] for t in baseline_trace if t["created"]] + [
        119,
        140,
        155,
        156,
        160,
        220,
        240,
        400,
        600,
    ]:
        summary["centroid_reference_probes_ORACLE"].append(
            dict(
                index=i,
                start_ms=rows[i]["start_ms"],
                reference_purity=rows[i]["purity"],
                centroids={
                    f"speaker-{j + 1:02d}": {
                        s: float(centroid @ prototype) for s, prototype in prototypes.items()
                    }
                    for j, centroid in enumerate(baseline_states[i])
                    if np.linalg.norm(centroid) > 0
                },
            )
        )
    summary["present_confidence"] = distribution([r["confidence"] for r in rows if r["present"]])
    write_json(output / "diagnosis.json", summary)
    print("Cache-only diagnosis complete; new neural computes=0; pure subset", len(spaced))
    for name, r in configurations.items():
        print(name, {k: r[k] for k in ("correct_s", "incorrect_s", "unknown_s", "predicted_count")})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    main(args.cache, args.output)
