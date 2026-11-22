"""Explicit simulated source preparation; never microphone/consent evidence."""
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
out = Path(__file__).parent / 'private_evidence' / 'technical_inputs'
out.mkdir(parents=True, exist_ok=False)
sources = Path(
    'C:/file/mia-participant-tracks-poc/experiments/participant_tracks_phase1/evidence/run_20261118'
)
tracks = []
for i in range(6):
    source = sources / f'track-{i % 3 + 1}.wav'
    wave, rate = sf.read(source, dtype='float32')
    assert rate == 16000 and wave.ndim == 1
    if i == 0:
        wave = np.tile(np.concatenate([wave, np.zeros(rate, dtype='float32')]), 6)
    pcm = (wave * np.float32(1 if i < 3 else 0.8)).astype('<f4').tobytes()
    target = out / f'client-{i}.f32le'
    target.write_bytes(pcm)
    tracks.append(
        {
            'file': str(target),
            'sample_rate': rate,
            'channels': 1,
            'source_fixture': str(source),
            'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'gain': 1 if i < 3 else 0.8,
            'long_track_technical_transform': (
                'six repetitions with explicit1s synthetic silence' if i == 0 else None
            ),
            'sha256': hashlib.sha256(pcm).hexdigest(),
        }
    )
(out / 'inputs.json').write_text(
    json.dumps(
        {
            'evidence': 'SIX_SIMULATED_CLIENT_STREAMS_FROM_PHASE1_EXCERPTS_NOT_INDEPENDENT_HUMAN_MICROPHONES',
            'tracks': tracks,
        },
        indent=2,
    ),
    encoding='utf-8',
)
print(out / 'inputs.json')
