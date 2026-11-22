"""New clock-only merge revision; never inference or rewriting original outputs."""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from experiments.participant_tracks_phase3.exports import merge, write_transcript  # noqa: E402


def run(directory):
    state = json.loads((directory / 'state.json').read_text(encoding='utf-8'))
    revision = state['sync_revision']
    docs = [
        json.loads((directory / t['track_id'] / 'transcript.json').read_text(encoding='utf-8'))
        for t in state['tracks']
        if (directory / t['track_id'] / 'transcript.json').exists()
    ]
    clocks = state.get('sync_clocks', {})
    result = merge(docs, clocks, state['meeting_id'])
    result['synchronization_revision'] = revision
    complete_audio = {t['track_id'] for t in state['tracks'] if t.get('audio')}
    pending = sorted(
        track for track in complete_audio if clocks.get(track, {}).get('status') != 'VALIDATED'
    )
    result['unvalidated_track_ids'] = pending
    result['incomplete_track_ids'] = [
        t['track_id'] for t in state['tracks'] if not t.get('audio')
    ]
    result['individual_processing_issues'] = [
        {'track_id': d['track_id'], 'status': d['status']}
        for d in docs
        if d['status'] != 'COMPLETE'
    ]
    if pending or not complete_audio:
        result['status'] = 'BLOCKED_UNVALIDATED_SYNCHRONIZATION'
    write_transcript(directory / 'synchronization', f'merged-revision-{revision}', result)
    return result


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--job-dir', type=Path, required=True)
    a = p.parse_args()
    print(json.dumps({'status': run(a.job_dir)['status']}))
