"""Isolated format trials using captured browser-fixture samples. No canonical recording is converted in place."""
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def ffmpeg(args, payload):
    started = time.perf_counter()
    run = subprocess.run(
        ['ffmpeg', '-v', 'error', '-nostdin', *args],
        input=payload,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    return run.stdout, (time.perf_counter() - started) * 1000


if __name__ == '__main__':
    folder, out = (Path(v).resolve() for v in sys.argv[1:3])
    out.mkdir(exist_ok=False)
    state = json.loads((folder / 'input_manifest.json').read_bytes())
    t = next(
        t
        for t in state['tracks']
        if t.get('audio', {}).get('virtual') and t['channels'] == 1 and t['sample_rate'] == 48000
    )
    reader = [
        'node',
        str(ROOT / 'apps/backend/multitrack/readSource.mjs'),
        str(folder),
        t['track_id'],
    ]
    source = subprocess.run(reader, stdout=subprocess.PIPE, check=True).stdout[: 48000 * 12 * 4]
    tracks = []
    metrics = []
    for name, codec, rate, fmt, extra in [
        ('float32', 'pcm_f32le', 48000, 'f32le', []),
        ('pcm16-48', 'pcm_s16le', 48000, 's16le', []),
        ('pcm16-16', 'pcm_s16le', 16000, 's16le', []),
        ('flac16-48', 'flac', 48000, 'flac', ['-sample_fmt', 's16']),
        ('opus24', 'libopus', 48000, 'opus', ['-b:a', '24k']),
        ('opus32', 'libopus', 48000, 'opus', ['-b:a', '32k']),
    ]:
        payload, encode = ffmpeg(
            [
                '-f',
                'f32le',
                '-ar',
                '48000',
                '-ac',
                '1',
                '-i',
                'pipe:0',
                '-ar',
                str(rate),
                '-c:a',
                codec,
                *extra,
                '-f',
                fmt,
                'pipe:1',
            ],
            source,
        )
        input_options = ['-f', fmt, '-ar', str(rate), '-ac', '1'] if fmt in ('f32le', 's16le') else []
        pcm, decode = ffmpeg(
            [*input_options, '-i', 'pipe:0', '-ac', '1', '-ar', str(rate), '-f', 'f32le', 'pipe:1'],
            payload,
        )
        file = out / (name + '.f32le')
        file.write_bytes(pcm)
        tracks.append(
            dict(
                file=str(file),
                sample_rate=rate,
                channels=1,
                sha256=hashlib.sha256(pcm).hexdigest(),
            )
        )
        duration = len(source) / (4 * 48000)
        metrics.append(
            dict(
                name=name,
                bytes=len(payload),
                bytes_per_mic_hour=len(payload) * 3600 / duration,
                upload_kbps=len(payload) * 8 / duration / 1000,
                encode_wall_ms=encode,
                decode_wall_ms=decode,
                decoded_frames=len(pcm) // 4,
                rate=rate,
                duration_error_samples=len(pcm) // 4 - round(duration * rate),
                source_bit_exact=(pcm == source),
            )
        )
    (out / 'inputs.json').write_text(
        json.dumps(
            dict(
                evidence='ISOLATED_CODEC_TRIAL_SAME_BROWSER_FIXTURE_NO_REFERENCE_TEXT',
                tracks=tracks,
            )
        ),
        encoding='utf8',
    )
    print(
        json.dumps(
            dict(
                source_sha256=hashlib.sha256(source).hexdigest(),
                duration_s=duration,
                metrics=metrics,
                wer_cer='NOT_MEASURED',
            ),
            indent=2,
        )
    )
