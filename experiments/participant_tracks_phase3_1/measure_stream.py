"""Measure the S01 child during a paced, store-to-journal technical replay on Windows."""
import json
import subprocess
import sys
import time
from pathlib import Path

import psutil

root=Path(__file__).resolve().parents[2]
command=['node',str(Path(__file__).with_name('streaming_smoke.mjs')),*sys.argv[1:]]
started=time.monotonic()
process=subprocess.Popen(command,cwd=root,stdout=subprocess.PIPE,text=True)
parent=psutil.Process(process.pid)
peak_rss=0
cpu={}
while process.poll() is None:
    try:
        for child in parent.children(recursive=True):
            try:
                if child.name().lower().startswith('python'):
                    times=child.cpu_times()
                    cpu[child.pid]=times.user+times.system
                    peak_rss=max(peak_rss,child.memory_info().rss)
            except psutil.NoSuchProcess:
                pass
    except psutil.NoSuchProcess:
        break
    time.sleep(.25)
output=process.communicate()[0]
if process.returncode:
    raise SystemExit(output or process.returncode)
replay=json.loads(output)
replay.update(native_cpu_seconds_sampled=sum(cpu.values()),native_peak_rss_sampled_bytes=peak_rss,
              wall_seconds=time.monotonic()-started,resource_interval_ms=250)
report=Path(replay['root'])/'paced-resources.json'
report.write_text(json.dumps(replay,indent=2),encoding='utf-8')
print(json.dumps({'path':str(report),**{k:replay[k] for k in ['count','wall_seconds','native_cpu_seconds_sampled','native_peak_rss_sampled_bytes','observed_p50_ms','observed_p95_ms']}}))
