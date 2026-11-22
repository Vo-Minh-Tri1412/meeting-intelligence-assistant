"""Per-track native attempts for primary meetings. Publish immutable files only from sealed attempts."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

from experiments.participant_tracks_phase3.exports import merge, write_transcript


def publish(source, target):
    """A hard link publishes a complete file atomically on the capture volume."""
    try:
        os.link(source, target)
    except FileExistsError:
        with source.open('rb') as a, target.open('rb') as b:
            if hashlib.file_digest(a, 'sha256').digest() != hashlib.file_digest(b, 'sha256').digest():
                raise ValueError(f'Immutable output conflict at {target.name}')


def track_attempt(directory, manifest, track, worker):
    tid = track['track_id']
    base = directory / 'batch_s02' / tid
    base.mkdir(parents=True, exist_ok=True)
    pointer = base / 'committed.json'
    if pointer.exists():
        return base / json.loads(pointer.read_text())['attempt']
    attempt = base / ('attempt-' + uuid.uuid4().hex)
    (attempt / tid).mkdir(parents=True)
    for audio in [track.get('audio'), *track.get('recovery', {}).get('runs', [])]:
        if audio and not audio.get('virtual'):
            rel = Path(audio['file'])
            if rel.parent != Path(tid):
                raise ValueError('Unexpected capture artifact path')
            os.link(directory / rel, attempt / rel)
    input_manifest = {
        'meeting_id': manifest['meeting_id'],
        'tracks': [track],
        'sync_clocks': manifest.get('sync_clocks', {}),
    }
    (attempt / 'input_manifest.json').write_text(json.dumps(input_manifest), encoding='utf-8')
    # Child workers install the existing native memory guard independently.
    command = [sys.executable, '-X', 'utf8', str(worker), '--job-dir', str(attempt)]
    if track.get('audio', {}).get('virtual'):
        command.extend(['--source-directory', str(directory)])
    result = subprocess.run(command)
    if result.returncode not in (0, 2) or not (attempt / 'batch_result.json').exists():
        raise RuntimeError(f'Interrupted native attempt for {tid}')
    for name in [
        'batch_result.json',
        'native_transcripts.jsonl',
        f'{tid}/transcript.json',
        f'{tid}/transcript.txt',
    ]:
        if not (attempt / name).is_file():
            raise RuntimeError('Incomplete native checkpoint')
    metadata = attempt / 'checkpoint.json'
    metadata.write_text(json.dumps({'attempt': attempt.name}), encoding='utf-8')
    publish(metadata, pointer)
    return attempt


def run_primary(directory, manifest, worker):
    # Use extended Win32 paths on Windows for nested immutable attempts in deep evidence directories.
    if os.name == 'nt':
        absolute = str(directory.resolve())
        prefix = chr(92) * 2 + '?' + chr(92)
        if not absolute.startswith(prefix):
            suffix = 'UNC' + chr(92) + absolute[2:] if absolute.startswith(chr(92) * 2) else absolute
            directory = Path(prefix + suffix)
    else:
        directory = directory.resolve()
    base = directory / 'batch_s02'
    base.mkdir(exist_ok=True)
    # OS releases this lock on parent exit; each native attempt has its own unique directory.
    with (base / 'worker.lock').open('a+b') as lock:
        lock.seek(0)
        if os.name == 'nt':
            import msvcrt

            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (directory / 'batch_result.json').is_file():
            existing = json.loads((directory / 'batch_result.json').read_text(encoding='utf-8'))
            return 0 if existing['status'] == 'COMPLETE' else 2
        started = time.perf_counter()
        stage = base / ('publication-' + uuid.uuid4().hex)
        stage.mkdir()
        docs, tracks, peaks = [], [], []
        clocks = dict(manifest.get('sync_clocks', {}))
        with (stage / 'native_transcripts.jsonl').open('xb') as combined:
            for track in manifest['tracks']:
                tid = track['track_id']
                attempt = track_attempt(directory, manifest, track, worker)
                batch = json.loads((attempt / 'batch_result.json').read_text(encoding='utf-8'))
                tracks.extend(batch['tracks'])
                peaks.append(batch.get('peak_private_commit_bytes') or 0)
                docs.append(json.loads((attempt / tid / 'transcript.json').read_text(encoding='utf-8')))
                for ext in ('json', 'txt'):
                    rel = Path(tid) / ('transcript.' + ext)
                    publish(attempt / rel, directory / rel)
                with (attempt / 'native_transcripts.jsonl').open('rb') as raw:
                    shutil.copyfileobj(raw, combined)
                clocks.setdefault(tid, track['clock'])
            combined.flush()
            os.fsync(combined.fileno())
        merged = merge(docs, clocks, manifest['meeting_id'])
        issues = [
            {'track_id': t['track_id'], 'status': t['status']}
            for t in tracks
            if t['status'] != 'COMPLETE'
        ]
        merged['individual_processing_issues'] = issues
        if issues or not tracks or any(c.get('status') != 'VALIDATED' for c in clocks.values()):
            merged['status'] = (
                'BLOCKED_INCOMPLETE_PROCESSING' if issues else 'BLOCKED_UNVALIDATED_SYNCHRONIZATION'
            )
        write_transcript(stage, 'merged_transcript', merged)
        for name in ('merged_transcript.json', 'merged_transcript.txt', 'native_transcripts.jsonl'):
            publish(stage / name, directory / name)
        status = 'COMPLETE' if tracks and not issues else 'ASR_BATCH_BLOCKED'
        result = {
            'meeting_id': manifest['meeting_id'],
            'status': status,
            'tracks': tracks,
            'merge_status': merged['status'],
            'peak_private_commit_bytes': max(peaks, default=0),
            'runtime_seconds': time.perf_counter() - started,
            'inference_concurrency': 1,
            'memory_cap_bytes': 3 * 1024**3,
            's02_max_input_seconds': 20,
            'real_microphone_validation': 'NOT_PERFORMED',
        }
        report = stage / 'batch_result.json'
        report.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
        publish(report, directory / report.name)
        return 0 if status == 'COMPLETE' else 2
