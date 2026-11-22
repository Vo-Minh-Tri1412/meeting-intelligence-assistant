"""Run only on a disposable copy of a completed segmented fixture. Never operate on the supplied evidence."""
import base64
import hashlib
import json
import os
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAINT = ROOT / 'experiments/participant_tracks_phase3_1/storage_maintenance.mjs'
BACKUP = Path(__file__).with_name('storage_backup.py')


def run(args, env, ok=True):
    result = subprocess.run(args, capture_output=True, env=env)
    if ok and result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace')[-1600:])
    return result


def main(native_run):
    capture = Path(tempfile.mkdtemp(prefix='mia-restore-drill-'))
    (folder,) = [p for p in (native_run / 'capture').iterdir() if p.is_dir()]
    source = capture / 'source' / folder.name
    original = Path(chr(92) * 2 + '?' + chr(92) + str(folder.resolve())) if os.name == 'nt' else folder
    shutil.copytree(original, source)
    env = {**os.environ, 'MIA_STORAGE_BACKUP_KEY': base64.b64encode(os.urandom(32)).decode()}
    state = json.loads((source / 'state.json').read_bytes())
    sealed = state['tracks']
    archive = []
    for track in sealed:
        row = run(['node', str(MAINT), 'publish', str(source.parent), folder.name, track['track_id']], env)
        archive.append(json.loads(row.stdout))
    out = capture / 'encrypted'
    result = run(['node', str(MAINT), 'backup', str(source.parent), folder.name, str(out)], env)
    backup = json.loads(result.stdout)
    restored = capture / 'restored' / folder.name
    restored.parent.mkdir()
    start = time.perf_counter()
    result = run([sys.executable, str(BACKUP), 'restore', str(out), str(restored)], env)
    restore = json.loads(result.stdout)
    samples = []
    for track in sealed:
        args = ['node', str(ROOT / 'apps/backend/multitrack/readSource.mjs'), str(restored), track['track_id']]
        contents = run(args, env).stdout
        assert len(contents) == track['bytes']
        # Verify WAV digest independently of the reader's own integrity checks.
        header = struct.pack(
            '<4sI8sIHHIIHH4sI',
            b'RIFF',
            36 + len(contents),
            b'WAVEfmt ',
            16,
            3,
            track['channels'],
            track['sample_rate'],
            track['sample_rate'] * 4 * track['channels'],
            4 * track['channels'],
            32,
            b'data',
            len(contents),
        )
        assert hashlib.sha256(header + contents).hexdigest() == track['audio']['sha256']
        samples.append(track['audio']['sample_count'])

    def journal(folder):
        db = sqlite3.connect((folder / 'streaming.sqlite').as_uri() + '?mode=ro', uri=True)
        try:
            return list(db.iterdump())
        finally:
            db.close()

    assert journal(restored) == journal(source)
    for name in ['state.json', 'input_manifest.json', 'batch_result.json']:
        assert (source / name).read_bytes() == (restored / name).read_bytes()
    verified_ms = (time.perf_counter() - start) * 1000
    # Inject faults in additional temporary fixture representations.
    wrong = {**env, 'MIA_STORAGE_BACKUP_KEY': base64.b64encode(os.urandom(32)).decode()}
    assert run([sys.executable, str(BACKUP), 'restore', str(out), str(capture / 'wrong')], wrong, False).returncode != 0
    partial = capture / 'partial'
    partial.mkdir()
    shutil.copyfile(out / 'manifest.gcm', partial / 'manifest.gcm')
    assert run([sys.executable, str(BACKUP), 'restore', str(partial), str(capture / 'missing')], env, False).returncode != 0
    assert not (capture / 'wrong').exists() and not (capture / 'missing').exists()
    # Lost key is intentional for this disposable forensic drill. Real backup keys require separate escrow.
    return dict(
        local_fixture=True,
        independent_failure_domain=False,
        archive=archive,
        backup=backup,
        restore=restore,
        backup_bytes=sum(p.stat().st_size for p in out.iterdir()),
        verified_restore_ms=verified_ms,
        verified_track_samples=samples,
        private_fixture=str(capture),
        raw_gc='BLOCKED',
        wrong_key_rejected=True,
        partial_backup_rejected=True,
    )


if __name__ == '__main__':
    print(json.dumps(main(Path(sys.argv[1]).resolve()), indent=2))
