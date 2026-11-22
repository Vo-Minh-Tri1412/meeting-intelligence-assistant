"""Pure export projection. Never identify a voice from its microphone owner."""
import json
from fractions import Fraction
from pathlib import Path


def save(path, value):
    path = Path(path)
    if path.exists():
        raise FileExistsError(path)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def transcript_txt(doc):
    lines = [
        f"Status: {doc['status']}",
        f"Meeting: {doc['meeting_id']}",
        f"Track: {doc.get('track_id', 'MERGED')}",
        'Voice identity: UNVERIFIED; microphone owner is not verified speaker.',
    ]
    if doc.get('error'):
        lines.append('Error: ' + doc['error'])
    for r in doc.get('segments', []) + doc.get('unsynchronized_segments', []):
        header = (
            f"[{r['track_id']} / {r['source_segment_id']}] "
            f"source {r['source_start_sample']}..{r['source_end_sample']} @ {r['source_sample_rate']}Hz; "
            f"meeting_ns={r.get('meeting_start_ns')}..{r.get('meeting_end_ns')}"
        )
        lines.append(f"{header}\n{r['text']}")
    return '\n'.join(lines) + '\n'


def merge(documents, clocks, meeting_id):
    projected = []
    unprojected = []
    for d in documents:
        for row in d['segments']:
            r = dict(row)
            clock = clocks.get(row['track_id'], {})
            clock = next(
                (
                    c
                    for c in reversed(clock.get('regions', []))
                    if c['valid_source_start_sample'] <= row['source_start_sample']
                    and c['valid_source_end_sample'] >= row['source_end_sample']
                ),
                clock,
            )
            r.update(
                meeting_start_ns=None,
                meeting_end_ns=None,
                speaker_id=None,
                speaker_attribution='UNVERIFIED_TRACK_OWNER_ONLY',
                sync_uncertainty_ns=clock.get('uncertainty_ns'),
            )
            # Numerical fit is insufficient: require explicit external validation evidence.
            p = clock.get('projection')
            within_validated_interval = clock.get('valid_source_start_sample', 0) <= row[
                'source_start_sample'
            ] and row['source_end_sample'] <= clock.get('valid_source_end_sample', float('inf'))
            if (
                clock.get('status') == 'VALIDATED'
                and clock.get('validation_evidence')
                and p
                and clock.get('uncertainty_ns') is not None
                and within_validated_interval
            ):
                rate = Fraction(
                    p['meeting_ns_per_source_sample_numerator'],
                    p['meeting_ns_per_source_sample_denominator'],
                )
                if rate <= 0:
                    raise ValueError('Invalid clock projection')
                for edge in ['start', 'end']:
                    r[f'meeting_{edge}_ns'] = p['anchor_meeting_ns'] + round(
                        (r[f'source_{edge}_sample'] - p['anchor_source_sample']) * rate
                    )
                    if r[f'meeting_{edge}_ns'] < 0:
                        raise ValueError('Negative meeting projection')
                r.update(
                    start_ms=r['meeting_start_ns'] / 1e6,
                    end_ms=r['meeting_end_ns'] / 1e6,
                    clock_status='VALIDATED_RELATIVE',
                )
                projected.append(r)
            else:
                r.update(start_ms=None, end_ms=None, clock_status='UNVALIDATED')
                unprojected.append(r)
    projected.sort(key=lambda r: (r['meeting_start_ns'], r['track_id'], r['source_segment_id']))
    return {
        'schema_version': 'mia-capture-3',
        'meeting_id': meeting_id,
        'status': 'BLOCKED_UNVALIDATED_SYNCHRONIZATION' if unprojected else 'COMPLETE',
        'segments': projected,
        'unsynchronized_segments': unprojected,
        'overlap_policy': 'PRESERVED_NO_TEXT_DEDUPLICATION',
        'note': 'Source boundaries are native S02 input crop bounds, not invented word timestamps.',
    }


def write_transcript(directory, filename, doc):
    save(directory / (filename + '.json'), doc)
    (directory / (filename + '.txt')).write_text(transcript_txt(doc), encoding='utf-8')
