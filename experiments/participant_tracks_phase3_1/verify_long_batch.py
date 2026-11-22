"""Validate the >2 GiB local Batch reader on a duration_probe fixture without multi-hour inference."""
import json
import sys
from pathlib import Path

import numpy as np

from experiments.participant_tracks_phase3_1.batch_source import open_working, source_pcm16

if __name__ == '__main__':
    probe = json.loads(Path(sys.argv[1]).read_bytes())
    (directory,) = [p for p in Path(probe['root']).iterdir() if p.is_dir()]
    (track,) = json.loads((directory / 'input_manifest.json').read_bytes())['tracks']
    n = track['audio']['sample_count']
    rate = track['sample_rate']
    channels = track['channels']
    with source_pcm16(directory, track) as file, open_working(file, track, True) as (reader, info):
        scratch_bytes = file.stat().st_size
        checks = []
        for sample in [1, rate + 1, n - 1]:
            reader.setpos(sample)
            actual = np.frombuffer(reader.readframes(1), dtype='<i2').astype(int)
            # duration_probe writes a fixed Float32 sinusoid except at each block's first sample.
            indices = (sample % rate) * channels + np.arange(channels)
            original = (0.25 * np.sin(indices / 11)).astype('float32')
            expected = np.floor(original * 32768).astype(int)
            assert np.array_equal(actual, expected), (sample, actual, expected)
            checks.append(sample)
        assert info.frames == n and scratch_bytes > 2**31
    assert not file.exists()
    print(
        json.dumps(
            dict(
                passed=True,
                source_bytes=track['bytes'],
                frames=n,
                channels=channels,
                rate=rate,
                source_container='RF64',
                scratch_bytes=scratch_bytes,
                checked_source_frames=checks,
                scratch_released=True,
            )
        )
    )
