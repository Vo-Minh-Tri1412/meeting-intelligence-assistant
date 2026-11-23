"""Stream approved source ranges through the original libsndfile PCM16 conversion."""
import json
import os
import shutil
import subprocess
import tempfile
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import numpy as np
import soundfile as sf

from meeting_audio.application.wav_reader import WavInfo, open_wav
from meeting_audio.settings import AudioSettings

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def scratch_lock(folder):
    with (folder / 'owner.lock').open('a+b') as handle:
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            try:
                yield
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                yield
            finally:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def clean_interrupted_scratch(directory):
    state = json.loads((directory / 'state.json').read_bytes())
    if (
        state.get('audit_hold')
        or state.get('recovery_hold')
        or state['job']['status'] in ('RUNNING', 'QUEUED')
    ):
        raise ValueError('Retention or job hold is active')
    removed = 0
    for folder in directory.glob('s02-temp-v1-*'):
        if folder.is_symlink() or (hasattr(folder, 'is_junction') and folder.is_junction()) or not folder.is_dir():
            continue
        items = list(folder.iterdir())
        if any(
            p.is_symlink() or not p.is_file() or p.name not in ('owner.lock', 'marker.json', 'input.wav')
            for p in items
        ):
            continue
        marker = folder / 'marker.json'
        if not marker.is_file() or not (folder / 'owner.lock').is_file():
            continue
        data = json.loads(marker.read_bytes())
        if data.get('schema') != 'mia-s02-scratch-1' or data.get('track') not in {
            t['track_id'] for t in state['tracks']
        }:
            continue
        try:
            with scratch_lock(folder):
                (folder / 'input.wav').unlink(missing_ok=True)
                marker.unlink()
        except OSError:
            continue
        (folder / 'owner.lock').unlink()
        folder.rmdir()
        removed += 1
    return removed


@contextmanager
def source_pcm16(directory, track):
    if directory is None:
        raise ValueError('Missing authorized Batch source directory')
    rate, channels = track['sample_rate'], track['channels']
    frames = track['audio']['sample_count']
    size = frames * channels * 2
    headroom = int(os.environ.get('MULTITRACK_MIN_FREE_BYTES', 67108864))
    if shutil.disk_usage(directory).free < size + headroom + 65536:
        raise RuntimeError('BLOCKED: insufficient headroom for Batch derivative')
    with tempfile.TemporaryDirectory(prefix='s02-temp-v1-', dir=directory) as tmp, scratch_lock(Path(tmp)):
        (Path(tmp) / 'marker.json').write_text(
            json.dumps({'schema': 'mia-s02-scratch-1', 'track': track['track_id']}),
            encoding='utf8',
        )
        working = Path(tmp) / 'input.wav'
        command = [
            'node',
            str(ROOT / 'apps/backend/multitrack/readSource.mjs'),
            str(directory),
            track['track_id'],
        ]
        with subprocess.Popen(command, stdout=subprocess.PIPE) as child:
            try:
                saved = 0
                with sf.SoundFile(
                    working,
                    'w',
                    samplerate=rate,
                    channels=channels,
                    subtype='PCM_16',
                    format='RF64' if size + 44 > 0xFFFFFFFF else 'WAV',
                ) as writer:
                    while block := child.stdout.read(4800 * channels * 4):
                        values = np.frombuffer(block, dtype='<f4').reshape(-1, channels)
                        writer.write(values)
                        saved += len(values)
                if child.wait() or saved != frames:
                    raise ValueError('Incomplete or corrupt frozen source')
            finally:
                if child.poll() is None:
                    child.kill()
        yield working


@contextmanager
def open_working(file, track, virtual):
    if not virtual or file.stat().st_size <= AudioSettings().max_upload_bytes:
        with open_wav(file, AudioSettings()) as (reader, info):
            yield reader, replace(info, sample_rate=16000)
        return
    with sf.SoundFile(file) as stream:
        if stream.subtype != 'PCM_16' or (stream.frames, stream.channels, stream.samplerate) != (
            track['audio']['sample_count'],
            track['channels'],
            track['sample_rate'],
        ):
            raise ValueError('Inconsistent local PCM16 derivative')

        class PCM16Reader:
            setpos = staticmethod(stream.seek)

            @staticmethod
            def readframes(count):
                return stream.read(count, dtype='int16').astype('<i2', copy=False).tobytes()

        rate = stream.samplerate
        yield (
            PCM16Reader(),
            WavInfo(rate, 16000, stream.channels, stream.frames),
        )
