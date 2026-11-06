"""Read-only real D1 playback diagnostics; localhost probe, never writes a verdict."""

import argparse
import io
import json
import math
import sys
import types
from pathlib import Path

import numpy as np
import soundfile as sf
import uvicorn
from fastapi.responses import Response
from fastapi.testclient import TestClient

from apps.dataset_review.app import create_app
from apps.dataset_review.catalog import digest, jsonl

OUT = Path("artifacts/dataset_audit/d2_bugfix")
PROBE_JS = """
document.querySelector('#run').onclick=async()=>{
 const result=[];
 const cases=await (await fetch('/probe/cases')).json();
 const context=new OfflineAudioContext(1,1,48000);
 for(const c of cases){
  try{
   const response=await fetch('/api/audio/'+c.token);
   const bytes=await response.arrayBuffer();
   if(!response.ok)throw new Error('HTTP '+response.status);
   const audio=await context.decodeAudioData(bytes);
   let peak=0,sum=0,zero=0,count=0;
   for(let ch=0;ch<audio.numberOfChannels;ch++)for(const v of audio.getChannelData(ch)){peak=Math.max(peak,Math.abs(v));sum+=v*v;zero+=v===0;count++;}
   result.push({...c,status:response.status,mime:response.headers.get('content-type'),duration_s:audio.duration,sample_rate:audio.sampleRate,channels:audio.numberOfChannels,peak,rms:Math.sqrt(sum/Math.max(1,count)),all_zero:zero===count});
  }catch(e){result.push({...c,error:String(e)});}
 }
 document.querySelector('#results').textContent=JSON.stringify(result,null,2);
 document.querySelector('#state').textContent='Hoàn tất '+result.length+' nguồn; đây là đo tín hiệu, không phải human review.';
};
"""


def prepare(output=OUT):
    output.mkdir(parents=True, exist_ok=True)
    args = (Path("artifacts/dataset_audit/d1/full"), Path("artifacts/dataset_audit/d1/local_roots.json"))
    app = create_app(*args, output/"probe_reviews.sqlite")
    catalog = app.state.catalog
    baseline = json.loads((output/"baseline.json").read_text(encoding="utf-8"))
    module = types.ModuleType("apps.dataset_review._legacy_playback_probe")
    module.__file__ = str(Path("apps/dataset_review/app.py").absolute())
    sys.modules[module.__name__] = module
    exec(compile(baseline["texts"]["apps/dataset_review/app.py"], "<D2 baseline>", "exec"), module.__dict__)
    legacy = module.create_app(*args, output/"legacy_probe_reviews.sqlite")
    aliases = []
    best = {}
    for row in jsonl(args[0]/"audited_inventory.jsonl"):
        if row["kind"] != "audio":
            continue
        for suffix in (" 1", " 2", " 3"):
            if row["path"].endswith(".mp3"+suffix):
                key = ("001456.mp3" not in row["path"], row["id"])
                if suffix not in best or key < best[suffix][0]:
                    best[suffix] = (key, row)
    for suffix in (" 1", " 2", " 3"):
        row = best[suffix][1]
        aliases.append(digest(row["id"].encode()))
        for active in (app, legacy):
            active.state.catalog.records[row["id"]] = row
            active.state.catalog.all_rows[row["id"]] = row
            active.state.catalog.tokens[digest(row["id"].encode())] = row["id"]
    tokens = catalog.sets["starter"]+aliases
    results = []
    with TestClient(app, base_url="http://127.0.0.1") as http, TestClient(legacy, base_url="http://127.0.0.1") as old_http:
        for index, token in enumerate(tokens):
            identity = catalog.identity(token)
            row = catalog.records[identity]
            raw = catalog.scoped_read(identity)
            audio, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
            rms = float(np.sqrt(np.mean(audio.astype(np.float64)**2)))
            response = http.get("/api/audio/"+token)
            portion = http.get("/api/audio/"+token, headers={"range": "bytes=11-111"})
            old = old_http.get("/api/audio/"+token)
            assert digest(raw) == row["sha256"] and raw == response.content
            assert portion.status_code == 206 and portion.content == raw[11:112]
            results.append({"position": index+1, "token": token, "id": identity,
                "source_sha256": digest(raw), "manifest_sha256": row["sha256"], "bytes": len(raw),
                "sample_rate": sr, "channels": audio.shape[1], "duration_s": len(audio)/sr,
                "peak": float(np.abs(audio).max()), "rms": rms, "rms_dbfs": 20*math.log10(rms) if rms else None,
                "zero_rms_dbfs_meaning": "negative infinity, not a finite floor",
                "http_status": response.status_code, "http_headers": dict(response.headers),
                "legacy_mime": old.headers["content-type"], "range_status": portion.status_code,
                "bytes_and_range_match": True, "d1_indicators": row["audio"], "warnings": row["warnings"]})
    (output/"real_after.json").write_text(json.dumps(results, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    cases = [{key: row[key] for key in ("token", "id")} for row in results]

    @app.get("/probe")
    def probe():
        return Response('<!doctype html><meta charset="utf-8"><title>D2 read-only probe</title><h1>Đo tín hiệu từ decoder trình duyệt</h1><button id="run">Đo 20 starter + 3 alias thật</button><p id="state">Chưa chạy</p><pre id="results"></pre><script src="/probe.js" defer></script>', media_type="text/html")

    @app.get("/probe.js")
    def javascript():
        return Response(PROBE_JS, media_type="text/javascript")

    @app.get("/probe/cases")
    def probe_cases():
        return cases

    print(json.dumps({"measured_files": len(results), "zero_signal_ids": [r["id"] for r in results if r["peak"] == 0],
                      "source_unchanged": True, "real_verdicts_saved_by_probe": 0}), flush=True)
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serve", action="store_true")
    arguments = parser.parse_args()
    application = prepare()
    if arguments.serve:
        uvicorn.run(application, host="127.0.0.1", port=8767, access_log=False)
