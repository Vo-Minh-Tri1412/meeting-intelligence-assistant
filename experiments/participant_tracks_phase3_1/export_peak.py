"""Sample allocated Windows file bytes during a paced capture and an overlapping ZIP build."""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from experiments.participant_tracks_phase3_1.storage_evidence import allocated


def footprint(folder):
    seen = set()
    total = derived = 0
    for path in folder.rglob('*'):
        try:
            if not path.is_file():
                continue
            stat = path.stat()
            key = (stat.st_dev, stat.st_ino)
            if key in seen:
                continue
            seen.add(key)
            size = allocated(path)
            total += size
            if any(p.startswith('zip-temp-v1-') for p in path.parts):
                derived += size
        except (FileNotFoundError, PermissionError):
            continue
    return total, derived


if __name__ == '__main__':
    parent = Path(tempfile.mkdtemp(prefix='mia-peak-'))
    env = {
        **os.environ,
        'MIA_STORAGE_PROFILE_PARENT': str(parent),
        'MIA_PROFILE_PRESSURE': 'export',
        'MIA_PROFILE_PRESSURE_SOURCE': sys.argv[1],
    }
    script = Path(__file__).with_name('storage_profile.mjs')
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen(
            ['node', str(script), 'segmented', 'capture', '2', '12', '16000', 'speech'],
            env=env,
            stdout=output,
        )
        samples = []
        while child.poll() is None:
            samples.append((time.perf_counter(), *footprint(parent)))
            time.sleep(0.05)
        if child.returncode:
            raise SystemExit(child.returncode)
        output.seek(0)
        profile = json.load(output)
    print(
        json.dumps(
            dict(
                samples=len(samples),
                observed_peak_allocated_bytes=max(s[1] for s in samples),
                after_allocated_bytes=footprint(parent)[0],
                observed_peak_export_allocated_bytes=max(s[2] for s in samples),
                max_sample_interval_ms=max(
                    (b[0] - a[0]) * 1000 for a, b in zip(samples, samples[1:])
                ),
                **profile['backgroundResult'],
                ack_ms=profile['ack_ms'],
            )
        )
    )
