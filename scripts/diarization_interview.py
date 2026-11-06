"""Single-source, local-only speaker evaluation. Reference labels never drive clustering."""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from meeting_audio.adapters.diarization.embedding_extractors import (
    AcousticSpectralEmbeddingExtractor,
)
from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.application.speaker_registry import OnlineSpeakerRegistry
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerEmbedding, SpeakerTurn


def parse_reference(path, duration):
    valid, invalid, header = [], [], False
    previous = -1
    with Path(path).open(encoding='utf-8-sig', newline='') as handle:
        for number, fields in enumerate(csv.reader(handle), 1):
            if not fields or not any(s.strip() for s in fields):
                continue
            if [s.strip().lower() for s in fields] == ['start_s', 'end_s', 'speaker_id']:
                header = True
                continue
            try:
                if len(fields) != 3:
                    raise ValueError('expected three columns')
                a, b = float(fields[0]), float(fields[1])
                if not np.isfinite(a+b) or not 0 <= a < b <= duration:
                    raise ValueError('non-positive duration or out-of-audio bounds')
                speaker = fields[2].strip()
                if speaker not in ('A', 'B'):
                    raise ValueError('unsupported speaker')
                valid.append(dict(start_s=a, end_s=b, speaker_id=speaker,
                                  line=number, out_of_order=a < previous))
                previous = a
            except ValueError as exc:
                invalid.append(dict(line=number, raw=','.join(fields), error=str(exc)))
    return sorted(valid, key=lambda r: r['start_s']), invalid, header


def atoms(reference, turns):
    points = sorted({r[k] for r in reference for k in ('start_s', 'end_s')} |
                    {t.start_ms/1000 for t in turns} | {t.end_ms/1000 for t in turns})
    for a, b in zip(points, points[1:]):
        refs = {r['speaker_id'] for r in reference if r['start_s'] < b and r['end_s'] > a}
        if not refs:
            continue  # Unknown reference coverage, never assumed silence.
        active = [t for t in turns if t.start_ms/1000 < b and t.end_ms/1000 > a]
        ids = {t.speaker_id for t in active if t.speaker_id is not None
               and not t.is_overlap and t.confidence > 0}
        predicted = next(iter(ids)) if len(ids) == 1 else None
        yield a, b, refs, predicted


def score(reference, turns):
    ref_ids = sorted({r['speaker_id'] for r in reference})
    pred_ids = sorted({t.speaker_id for t in turns if t.speaker_id is not None})
    weights = np.zeros((len(pred_ids), len(ref_ids)))
    timeline = list(atoms(reference, turns))
    for a, b, refs, predicted in timeline:
        if predicted is not None:
            for ref in refs:
                weights[pred_ids.index(predicted), ref_ids.index(ref)] += b-a
    mapping = {}
    if weights.size:
        ii, jj = linear_sum_assignment(-weights)
        mapping = {pred_ids[i]: ref_ids[j] for i, j in zip(ii, jj)}
    correct = wrong = unknown = union = overlap = 0.
    for a, b, refs, predicted in timeline:
        d = b-a
        union += d
        overlap += d * (len(refs) > 1)
        if predicted is None:
            unknown += d*len(refs)
        else:
            if mapping.get(predicted) in refs:
                correct += d
            else:
                wrong += d  # Extra unmapped named clusters are confusion, not hidden as unknown.
            unknown += d*(len(refs)-1)
    total = correct+wrong+unknown
    rows = []
    matrix = {}
    for row in reference:
        durations = Counter()
        for a, b, refs, predicted in timeline:
            d = min(b, row['end_s'])-max(a, row['start_s'])
            if d > 0:
                durations[predicted or 'unknown'] += d
                if predicted:
                    matrix.setdefault(row['speaker_id'], Counter())[predicted] += d
        winner = durations.most_common(1)[0][0] if durations else 'unknown'
        mapped = mapping.get(winner)
        rows.append({**row, 'predicted_id':winner, 'mapped_speaker':mapped,
                     'status':'unknown' if winner == 'unknown' else
                              'match' if mapped == row['speaker_id'] else 'mismatch',
                     'duration_by_predicted_id':dict(durations)})
    returns = []
    prior = {}
    for i, row in enumerate(rows):
        ref = row['speaker_id']
        if ref in prior:
            j = prior[ref]
            if any(r['speaker_id'] != ref for r in rows[j+1:i]):
                earlier = rows[j]['predicted_id']
                returns.append({'line':row['line'], 'prior_line':rows[j]['line'],
                                'speaker':ref, 'raw_id_same':earlier == row['predicted_id'],
                                'both_correct':rows[j]['status'] == row['status'] == 'match',
                                'both_assigned':earlier != 'unknown' and row['predicted_id'] != 'unknown'})
        prior[ref] = i
    return dict(mapping=mapping, correct_s=correct, incorrect_s=wrong, unknown_s=unknown,
                reference_speaker_seconds=total, labeled_union_s=union, overlap_s=overlap,
                correct_fraction=correct/total if total else None,
                confusion_fraction=wrong/total if total else None,
                unknown_fraction=unknown/total if total else None,
                predicted_count=len(pred_ids), reference_count=len(ref_ids),
                confusion_duration_matrix={k:dict(v) for k, v in matrix.items()},
                interval_review=rows, returning_turns=returns,
                policy='Global one-to-one mapping; collar0; labeled-region speaker-seconds; '
                       'overlap adds reference speaker-seconds; no full-file DER/JER or false-alarm claim.')


class CachedExtractor:
    """One full pass; store embeddings and reuse them without model callbacks."""

    def __init__(self, extractor, output, dimension):
        self.extractor, self.output, self.dimension = extractor, Path(output), dimension
        self.rows = []
        self.vectors = []

    def extract(self, audio):
        result = self.extractor.extract(audio)
        self.rows.append(dict(start_ms=audio.start_ms, end_ms=audio.end_ms,
                              samples=len(audio.samples), present=result is not None,
                              speech_duration_ms=0 if result is None else result.speech_duration_ms,
                              confidence=0 if result is None else result.confidence))
        self.vectors.append(np.zeros(self.dimension, np.float32) if result is None else result.vector)
        if len(self.rows) % 100 == 0:
            print(self.output.name, 'windows', len(self.rows), flush=True)
        return result

    def save(self):
        np.savez_compressed(self.output.with_suffix('.npz'), vectors=np.stack(self.vectors))
        self.output.with_suffix('.json').write_text(json.dumps(self.rows, indent=2), encoding='utf8')


def centered_turns(rows, vectors, registry=None):
    """Diagnostic projection: centers partition supports, not greedy full-window ownership.

    Embedding inference is not rerun. This optional downstream analysis does not
    change production turn defaults or manufacture token-level alignment.
    """
    registry = registry or OnlineSpeakerRegistry()
    centers = [(r['start_ms']+r['end_ms'])//2 for r in rows]
    turns = []
    for i, (row, vector) in enumerate(zip(rows, vectors)):
        embedding = (SpeakerEmbedding(vector, row['speech_duration_ms'], row['confidence'])
                     if row['present'] else None)
        result = registry.assign(embedding)
        left = row['start_ms'] if i == 0 else (centers[i-1]+centers[i])//2
        right = row['end_ms'] if i == len(rows)-1 else (centers[i]+centers[i+1])//2
        if right > left:
            turns.append(SpeakerTurn(left, right, result.speaker_id, result.confidence,
                                     is_overlap=embedding is not None and result.speaker_id is None))
    return turns


async def infer_all(run):
    from dataclasses import asdict

    from meeting_audio.adapters.diarization.neural_embedding import (
        SherpaOnnxSpeakerEmbeddingExtractor,
    )

    run = Path(run)
    if (run/'neural_embeddings.npz').exists():
        raise FileExistsError('Inference cache exists; use --evaluate-only or a new run directory')
    x = np.load(run/'audio_16k.npy', allow_pickle=False)
    validation = json.loads((run/'data_validation.json').read_text(encoding='utf8'))
    if hashlib.sha256(Path(validation['labels']).read_bytes()).hexdigest() != validation['labels_sha256']:
        raise ValueError('Reference changed since validation')
    reference, invalid, _ = parse_reference(validation['labels'], validation['duration_s'])
    receipt = json.loads((run/'model_receipt.json').read_text())
    policy = {'window_ms':2000, 'step_ms':250, 'collar_s':0,
              'registry':'unchanged defaults0.65/0.55/margin0.08/EMA0.25/max8',
              'neural_min_active_s':1, 'spectral_min_active_s':.25,
              'reason':'Base ResNet34 training num_frms200 x10ms, filter min100; not LM. '
                       'Both backends same2s/250ms windows; no label-guided window generation.'}
    (run/'evaluation_policy.json').write_text(json.dumps(policy, indent=2), encoding='utf8')
    backends = {'spectral':AcousticSpectralEmbeddingExtractor(),
                'neural':SherpaOnnxSpeakerEmbeddingExtractor(receipt['path'], expected_sha256=receipt['sha256'])}
    summary = {}
    for name, extractor in backends.items():
        cache = CachedExtractor(extractor, run/(name+'_embeddings'), 24 if name == 'spectral' else extractor.dimension)
        diarizer = PyannoteDiarizer(extractor=cache, subwindow_ms=2000, step_ms=250)
        turns = await diarizer.diarize_turns(AudioSlice(x, 16000, 0, round(len(x)*1000/16000)))
        cache.save()
        (run/(name+'_turns.json')).write_text(json.dumps([asdict(t) for t in turns], indent=2), encoding='utf8')
        primary = score(reference, turns)
        centered = centered_turns(cache.rows, cache.vectors)
        (run/(name+'_centered_turns.json')).write_text(json.dumps([asdict(t) for t in centered], indent=2), encoding='utf8')
        summary[name] = {'primary':primary, 'centered_diagnostic':score(reference, centered),
                         'windows':len(cache.rows), 'embedding_count':sum(r['present'] for r in cache.rows),
                         'model_compute_calls':getattr(extractor, 'inference_calls', 0)}
        print(name, 'primary', {k:primary[k] for k in ['predicted_count','correct_fraction','confusion_fraction','unknown_fraction']}, flush=True)
    (run/'scores.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf8')
    neural = summary['neural']['primary']
    with (run/'DIARIZATION_PREDICTIONS.csv').open('w', newline='', encoding='utf8') as f:
        writer = csv.writer(f)
        writer.writerow(['start_s','end_s','predicted_speaker_id','mapped_reference','confidence','is_overlap'])
        for row in json.loads((run/'neural_turns.json').read_text()):
            writer.writerow([row['start_ms']/1000,row['end_ms']/1000,row['speaker_id'],
                             neural['mapping'].get(row['speaker_id']),row['confidence'],row['is_overlap']])
    print('FULL PASS COMPLETE; downstream cache ready; invalid reference rows', len(invalid), flush=True)


def evaluate_cached(run):
    """Re-score saved turns without importing/loading a neural runtime."""
    run = Path(run)
    validation = json.loads((run/'data_validation.json').read_text(encoding='utf8'))
    if hashlib.sha256(Path(validation['labels']).read_bytes()).hexdigest() != validation['labels_sha256']:
        raise ValueError('Reference changed since validation')
    reference, invalid, _ = parse_reference(validation['labels'], validation['duration_s'])
    if invalid:
        raise ValueError('Reference changed or contains invalid rows; inspect before scoring')
    output = {}
    for backend in ('spectral', 'neural'):
        output[backend] = {}
        for name, suffix in [('primary', '_turns'), ('centered_diagnostic', '_centered_turns')]:
            data = json.loads((run/(backend+suffix+'.json')).read_text(encoding='utf8'))
            output[backend][name] = score(reference, [SpeakerTurn(**r) for r in data])
    (run/'cached_scores.json').write_text(json.dumps(output, indent=2), encoding='utf8')
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', required=True, type=Path)
    parser.add_argument('--evaluate-only', action='store_true')
    args = parser.parse_args()
    if args.evaluate_only:
        evaluate_cached(args.run)
    else:
        asyncio.run(infer_all(args.run))
