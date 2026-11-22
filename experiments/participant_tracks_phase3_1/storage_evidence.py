"""Inspect two finalized native fixture runs, without opening their stores for writing."""
import argparse
import collections
import ctypes
import json
import os
import shutil
import sqlite3
import tempfile
from pathlib import Path


def allocated(file):
    if os.name != 'nt':
        return file.stat().st_size
    import msvcrt
    from ctypes import wintypes as w

    class FileStandardInfo(ctypes.Structure):
        _fields_ = [
            ('allocation', ctypes.c_longlong),
            ('length', ctypes.c_longlong),
            ('links', w.DWORD),
            ('delete_pending', ctypes.c_ubyte),
            ('directory', ctypes.c_ubyte),
        ]

    query = ctypes.windll.kernel32.GetFileInformationByHandleEx
    query.argtypes = (w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD)
    info = FileStandardInfo()
    with file.open('rb') as stream:
        if not query(msvcrt.get_osfhandle(stream.fileno()), 1, ctypes.byref(info), ctypes.sizeof(info)):
            raise OSError('FileStandardInfo unavailable')
    return info.allocation


def category(p):
    name = p.name
    if name.endswith(('.pcm', '.f32le')):
        return 'source'
    if name.endswith('.zst'):
        return 'archive'
    if 'working' in name or 's02-temp-' in str(p):
        return 'batch_working'
    if name.startswith('recovered-'):
        return 'recovered'
    if name.endswith('.wav'):
        return 'wav'
    if name.endswith('.zip'):
        return 'zip'
    if name == 'chunks.jsonl' or name.startswith('source.sqlite'):
        return 'source_index'
    if name.startswith('streaming.sqlite'):
        return 'journal'
    if 'batch_s02' in p.parts:
        return 'checkpoint'
    if '.tmp' in name or 'candidate-' in name:
        return 'temporary'
    return 'metadata_and_results'


def inspect(directory):
    (folder,) = [p for p in (directory / 'capture').iterdir() if p.is_dir()]
    manifest = json.loads((folder / 'input_manifest.json').read_bytes())
    sizes = collections.defaultdict(
        lambda: dict(logical=0, allocated_unique=0, hardlinked_logical=0, files=0)
    )
    seen = set()
    extended = (
        Path(chr(92) * 2 + '?' + chr(92) + str(folder.resolve()))
        if os.name == 'nt'
        else folder.resolve()
    )
    files = sorted((p for p in extended.rglob('*') if p.is_file()), key=lambda p: len(p.parts))
    for p in files:
        stat = p.stat()
        key = (stat.st_dev, stat.st_ino)
        row = sizes[category(p)]
        row['logical'] += stat.st_size
        row['files'] += 1
        if key in seen:
            row['hardlinked_logical'] += stat.st_size
        else:
            row['allocated_unique'] += allocated(p)
            seen.add(key)
    native = [json.loads(line) for line in (folder / 'native_transcripts.jsonl').read_bytes().splitlines()]
    with tempfile.TemporaryDirectory() as scratch:
        for suffix in ('', '-wal'):
            file = folder / ('streaming.sqlite' + suffix)
            if file.exists():
                shutil.copyfile(file, Path(scratch) / file.name)
        db = sqlite3.connect(Path(scratch) / 'streaming.sqlite')
        try:
            journal = [json.loads(row) for (row,) in db.execute('SELECT row FROM events ORDER BY id')]
        finally:
            db.close()

    def signatures(rows, fields):
        grouped = collections.defaultdict(list)
        for row in rows:
            grouped[row['participant_id']].append([row[f] for f in fields])
        return grouped

    summary = dict(
        categories=sizes,
        allocated_bytes=sum(x['allocated_unique'] for x in sizes.values()),
        mic_hours=sum(
            t['bytes'] / (t['channels'] * 4 * t['sample_rate'] * 3600) for t in manifest['tracks']
        ),
    )
    return (
        summary,
        signatures(
            native,
            [
                'source_segment_id',
                'source_start_sample',
                'source_end_sample',
                'native_input_sha256',
                'text',
            ],
        ),
        signatures(
            journal,
            ['revision', 'status', 'source_sample_start', 'source_sample_end', 'text', 'disposition'],
        ),
    )


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path)
    args = parser.parse_args()
    a, old_batch, old_s01 = inspect(args.baseline.resolve())
    b, new_batch, new_s01 = inspect(args.candidate.resolve())
    print(
        json.dumps(
            dict(
                before=a,
                after=b,
                s02_identical=old_batch == new_batch,
                s01_identical=old_s01 == new_s01,
                crops=sum(map(len, new_batch.values())),
                events=sum(map(len, new_s01.values())),
            ),
            indent=2,
        )
    )
    if old_batch != new_batch or old_s01 != new_s01:
        raise SystemExit(1)
