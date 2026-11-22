"""Write a small, text/audio-free summary from private experimental results."""
import collections
import hashlib
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PRIVATE = Path(__file__).parent / 'private_evidence'


def read(file):
    return json.loads(file.read_bytes())


def quant(values, q):
    return round(sorted(values)[max(0, math.ceil(len(values) * q) - 1)], 3) if values else None


def server(a):
    captures = [r for r in a['per_chunk'] if r['stage'] == 'capture']
    asr = [r for r in a['per_chunk'] if r['stage'] == 'asr']
    worker_peak = max((r.get('rss', 0) for r in asr), default=0)
    slopes = []
    if a['cursors'] and a['mode'] != 'replay':
        x, y = a['cursors'][len(a['cursors']) // 2], a['cursors'][-1]
        for old, new in zip(x['tracks'], y['tracks']):
            b0 = (old['saved'] - old['processed']) / a['rate']
            b1 = (new['saved'] - new['processed']) / a['rate']
            slopes.append(
                dict(
                    end_backlog_s=round(b1, 4),
                    second_half_s_per_s=round((b1 - b0) / ((y['at'] - x['at']) / 1000), 5),
                )
            )
    keys = [
        'label',
        'mode',
        'count',
        'seconds',
        'rate',
        'signal',
        'ack_ms',
        'publication',
        'stage_total_ms',
        'first_dispatch_ms',
        'warmup_ms',
        'worker_cpu_ms',
        'node_max_rss_kib',
        'loop_p99_ms',
        'cpu_core_busy',
        'journal_ms',
        'dispatch_ms',
        'backgroundResult',
    ]
    stage_keys = ['queue_ms', 'validate_hash_ms', 'data_sync_ms', 'index_commit_ms']
    return {
        **{k: a.get(k) for k in keys},
        'worker_peak_rss': worker_peak or None,
        'capture_stage_p95_ms': {k: quant([r[k] for r in captures], 0.95) for k in stage_keys},
        'cursors': slopes,
        'all_saved_accounted': (
            all(m['saved_cursor'] == m['processed'] for m in a['marks']) if asr else None
        ),
    }


def browser(folder):
    report = read(folder / 'BROWSER_REPORT.json')
    s = report['streamingEvidence']
    lat = s['latency_estimated_ms']
    keys = [
        'contexts',
        'layout',
        'capture_gate',
        'complete_tracks',
        'reconnect_new_epoch',
        'other_mic_read_http',
        'zip',
    ]
    result = {k: report.get(k) for k in keys}
    result.update(publication=lat, by_status=s.get('byStatus'), ml=s['ml_status'], trace=folder.name)
    if (folder / 'CAPTURE_TIMING.json').exists():
        obs = [r for group in read(folder / 'CAPTURE_TIMING.json') for r in group]
        result['ack_rtt_ms'] = [quant([r['ack_rtt_ms'] for r in obs], q) for q in [0.5, 0.95, 0.99]]
        result['graph_to_main_p95_ms'] = quant(
            [r['graph_to_main_ms'] for r in obs if r['graph_to_main_ms'] is not None], 0.95
        )
    if (folder / 'SERVER_TIMING.json').exists():
        rows = read(folder / 'SERVER_TIMING.json')
        end = max(r['at_ms'] for r in rows if r['stage'] == 'capture')
        active = [r for r in rows if r['stage'] == 'asr' and r['at_ms'] < end]
        cost = collections.Counter()
        for r in active:
            cost.update(r.get('worker') or {})
        result.update(
            active_python_stage_ms={k: round(v, 3) for k, v in cost.items()},
            first_dispatch_ms=active[0]['dispatch_ms'],
            worker_rss_peak=max(r.get('rss', 0) for r in active),
        )
    return result


def signatures():
    groups = [
        'apps/backend/multitrack',
        'apps/api/src/meeting_api/multitrack_stream.py',
        'apps/frontend/public/audio/multitrack-capture-worklet.js',
        'apps/frontend/src/hooks/multiTrackCapture.js',
        'experiments/participant_tracks_phase3/batch.py',
        'experiments/participant_tracks_phase3_1',
    ]
    files = {}
    for rel in groups:
        base = ROOT / rel
        for p in base.iterdir() if base.is_dir() else [base]:
            if p.is_file() and p.suffix in ('.js', '.mjs', '.py'):
                files[p.relative_to(ROOT).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    return files


if __name__ == '__main__':
    d = Path(sys.argv[1])
    result = {
        'benchmarks': {},
        'browsers': {},
        'artifacts': {},
        'checkout_source_sha256': signatures(),
    }
    for pat in (
        'before-*.json',
        'after-*.json',
        'matrix-*.json',
        'codec-paced-*.json',
        'pressure-*.json',
    ):
        for p in sorted(d.glob(pat)):
            if p.stat().st_size:
                result['benchmarks'][p.stem] = server(read(p))
    for name in sys.argv[2:]:
        result['browsers'][name] = browser(PRIVATE / name)
    for n in [
        'paced-50min',
        'accelerated-4h',
        'rotation-30',
        'rotation-60',
        '100k',
        'rf64-4h',
        'long-batch',
        'native-state',
        'format-table',
        'final-parity',
        'final-archive-restore',
        'final-zip',
        'derivative-peak',
    ]:
        p = d / (n + '.json')
        if p.is_file() and p.stat().st_size:
            result['artifacts'][n] = read(p)
    print(json.dumps(result, indent=2))
