"""Encrypted offline backup. Invoke backup through storage_maintenance under its store lock."""
import argparse
import base64
import hashlib
import io
import json
import os
import re
import sqlite3
import tempfile
import time
import uuid
from pathlib import Path, PurePosixPath

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

BLOCK = 1024 * 1024


def encrypt(source, target, key, context):
    nonce = os.urandom(12)
    encoder = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    encoder.authenticate_additional_data(context)
    digest = hashlib.sha256()
    size = 0
    with target.open('xb') as out:
        out.write(nonce)
        while block := source.read(BLOCK):
            digest.update(block)
            size += len(block)
            out.write(encoder.update(block))
        out.write(encoder.finalize())
        out.write(encoder.tag)
        out.flush()
        os.fsync(out.fileno())
    return dict(bytes=size, sha256=digest.hexdigest())


def decrypt(source, sink, key, context):
    with source.open('rb') as f:
        remaining = f.seek(0, 2) - 28
        if remaining < 0:
            raise ValueError('Truncated encrypted backup')
        f.seek(-16, 2)
        tag = f.read(16)
        f.seek(0)
        decoder = Cipher(algorithms.AES(key), modes.GCM(f.read(12), tag)).decryptor()
        decoder.authenticate_additional_data(context)
        digest = hashlib.sha256()
        count = 0
        while remaining:
            block = f.read(min(BLOCK, remaining))
            if not block:
                raise ValueError('Truncated encrypted payload')
            raw = decoder.update(block)
            digest.update(raw)
            count += len(raw)
            sink.write(raw)
            remaining -= len(block)
        sink.write(decoder.finalize())
        return dict(bytes=count, sha256=digest.hexdigest())


def snapshot(dbfile, temp):
    # SQLite online-backup includes committed WAL rows. Never copy a live DB main file alone.
    if os.name == 'nt' and str(dbfile).startswith(chr(92) * 2 + '?' + chr(92)):
        plain = str(dbfile)[4:]
        dbfile = Path(chr(92) * 2 + plain[4:] if plain.startswith('UNC' + chr(92)) else plain)
    with sqlite3.connect(dbfile.as_uri() + '?mode=ro', uri=True) as src, sqlite3.connect(temp) as dst:
        src.backup(dst)
        if dst.execute('PRAGMA integrity_check').fetchone() != ('ok',):
            raise ValueError('SQLite backup integrity check failed')
    src.close()
    dst.close()


def backup(source, target, key):
    if source == target or source in target.parents:
        raise ValueError('Choose a distinct, new backup location')
    state = json.loads((source / 'state.json').read_bytes())
    if state['phase'] != 'FINALIZED' or state['job']['status'] in ('QUEUED', 'RUNNING'):
        raise ValueError('Backup requires a sealed quiescent meeting')
    target.mkdir(mode=0o700, exist_ok=False)
    files = []
    extended = (
        Path(chr(92) * 2 + '?' + chr(92) + str(source))
        if os.name == 'nt' and not str(source).startswith(chr(92) * 2 + '?')
        else source
    )
    for p in sorted(extended.rglob('*')):
        if p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction()):
            raise ValueError('Unexpected external backup reference')
        if not p.is_file() or p.name.endswith(('.sqlite-shm', '.sqlite-wal', '.sqlite-journal')):
            continue
        name = p.relative_to(extended).as_posix()
        obj = uuid.uuid4().hex
        with tempfile.TemporaryDirectory() as scratch:
            payload = p
            if p.suffix == '.sqlite':
                payload = Path(scratch) / 'snapshot.sqlite'
                snapshot(p, payload)
            with payload.open('rb') as f:
                stats = encrypt(f, target / obj, key, name.encode())
        files.append(dict(name=name, blob=obj, **stats))
    index = dict(
        version=1,
        meeting_id=state['meeting_id'],
        finalized_at=state['finalized_at'],
        files=files,
    )
    encrypt(io.BytesIO(json.dumps(index).encode()), target / 'manifest.gcm', key, b'mia-backup-manifest-v1')
    return len(files)


def restore(source, target, key):
    if target.exists() or target in source.parents or source in target.parents:
        raise ValueError('Restore requires a new independent directory')
    if (source / 'manifest.gcm').stat().st_size > 64 * 1024**2:
        raise ValueError('Backup index exceeds supported size')
    buf = io.BytesIO()
    decrypt(source / 'manifest.gcm', buf, key, b'mia-backup-manifest-v1')
    index = json.loads(buf.getvalue())
    if index['version'] != 1:
        raise ValueError('Unexpected backup version')
    # Use a private staging directory. Publish only after every authentication tag and hash passes.
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.restore-') as tmp:
        folder = Path(tmp) / 'meeting'
        folder.mkdir(mode=0o700)
        extended = Path(chr(92) * 2 + '?' + chr(92) + str(folder)) if os.name == 'nt' else folder
        for item in index['files']:
            name = item['name']
            rel = PurePosixPath(name)
            if (
                rel.is_absolute()
                or '..' in rel.parts
                or '\\' in name
                or ':' in name
                or not re.fullmatch('[a-f0-9]{32}', item['blob'])
            ):
                raise ValueError('Invalid backup member')
            path = extended.joinpath(*rel.parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as out:
                result = decrypt(source / item['blob'], out, key, name.encode())
                out.flush()
                os.fsync(out.fileno())
            if any(result[k] != item[k] for k in result):
                raise ValueError('Restored digest mismatch')
        if json.loads((folder / 'state.json').read_bytes())['meeting_id'] != index['meeting_id']:
            raise ValueError('Restored identity mismatch')
        folder.rename(target)
    return len(index['files'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['backup', 'restore'])
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    args = parser.parse_args()
    key = base64.b64decode(os.environ['MIA_STORAGE_BACKUP_KEY'], validate=True)
    if len(key) != 32:
        raise ValueError('Provide a 32-byte base64 key from a separate secret store')
    started = time.perf_counter()
    fn = backup if args.action == 'backup' else restore
    count = fn(args.source.resolve(), args.target.resolve(), key)
    print(
        json.dumps(
            dict(
                action=args.action,
                files=count,
                elapsed_ms=(time.perf_counter() - started) * 1000,
                raw_gc='BLOCKED',
            )
        )
    )
