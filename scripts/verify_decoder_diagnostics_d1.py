"""Serial, non-destructive codec diagnostics pass over unique audited MP3 bytes.

libsndfile/mpg123 can emit C stderr while successfully decoding. fd capture is
intentionally single-process/serial; redirecting it in concurrent threads would
misattribute messages. No model inference or waveform copies are produced.
"""

import argparse
import collections
import hashlib
import json
import os
import re
import sqlite3
import tempfile
from pathlib import Path

import soundfile as sf
from audit_datasets_d1 import decode_audio, sha_file


def diagnostic(path):
    frames=0
    failure=None
    with tempfile.TemporaryFile() as captured:
        saved=os.dup(2)
        try:
            os.dup2(captured.fileno(),2)
            with sf.SoundFile(path) as audio:
                for block in audio.blocks(blocksize=262144,dtype="float32",always_2d=True):
                    frames+=len(block)
        except (OSError,RuntimeError,ValueError) as exc:
            failure=type(exc).__name__
        finally:
            os.dup2(saved,2)
            os.close(saved)
        captured.seek(0)
        messages=captured.read().decode("utf-8",errors="replace")
    lines=[re.sub(r"\[[^\]]+\]", "[decoder]", line) for line in messages.splitlines() if line.strip()]
    counts=collections.Counter(lines)
    return {"decoded_samples":frames,"exception":failure,"diagnostic_count":sum(counts.values()),
            "diagnostics":[{"message":s,"count":n} for s,n in sorted(counts.items())],
            "raw_diagnostics_sha256":hashlib.sha256(messages.encode()).hexdigest(),
            "status":"DECODE_EXCEPTION" if failure else "RECOVERED_WITH_CODEC_DIAGNOSTICS" if lines else "NO_DIAGNOSTICS_OBSERVED"}


def run(directory):
    env=json.loads((directory/"environment.json").read_text(encoding="utf-8"))
    db=sqlite3.connect(directory/"audit.sqlite")
    jobs=list(db.execute("SELECT sha,MIN(id) FROM files WHERE kind='audio' AND sha IS NOT NULL GROUP BY sha ORDER BY sha"))
    totals=collections.Counter()
    with (directory/"decoder_diagnostics.jsonl").open("w",encoding="utf-8",newline="\n") as output:
        for index,(sha,identity) in enumerate(jobs,1):
            root,relative=identity.split(":",1)
            if not re.search(r"\.mp3(?: \d+)?$",relative,re.I):
                continue
            path=Path(env["roots"][root])/relative
            try:
                result=diagnostic(path)
            except OSError as exc:
                result={"status":"UNABLE_TO_VERIFY","error":type(exc).__name__,"diagnostic_count":0}
            output.write(json.dumps({"sha256":sha,"representative":identity,**result},ensure_ascii=False,sort_keys=True)+"\n")
            totals[result["status"]]+=1
            if index%2000==0:
                print(json.dumps({"stage":"serial_codec_diagnostics","unique_index":index,"total":len(jobs)}),flush=True)
    db.close()
    print(json.dumps({"stage":"diagnostics_complete","counts":dict(totals)}),flush=True)


def repeatability(directory):
    """Investigate historical PCM disagreements; cache replay is not fresh decode."""
    env=json.loads((directory/"environment.json").read_text(encoding="utf-8"))
    db=sqlite3.connect(directory/"audit.sqlite")
    candidates=list(db.execute("""SELECT sha FROM decode_cache
        GROUP BY sha HAVING COUNT(DISTINCT json_extract(result,'$.decoded_sha256'))>1 ORDER BY sha"""))
    results=[]
    for (sha,) in candidates:
        found=db.execute("SELECT MIN(id) FROM files WHERE kind='audio' AND sha=?",(sha,)).fetchone()[0]
        if not found:
            continue
        root,relative=found.split(":",1)
        path=Path(env["roots"][root])/relative
        cached=[{"cache_signature":v,"decoded_sha256":json.loads(raw).get("decoded_sha256")}
            for v,raw in db.execute("SELECT version,result FROM decode_cache WHERE sha=? ORDER BY version",(sha,))]
        before=sha_file(path)
        fresh=[]
        for _ in range(3):
            measured=decode_audio(path)
            fresh.append({k:measured.get(k) for k in ("status","decoded_sha256","samples","peak","rms","issues")})
        after=sha_file(path)
        results.append({"sha256":sha,"representative":found,"cached_runs":cached,"fresh_serial_runs":fresh,
            "fresh_serial_consistent":len({r["decoded_sha256"] for r in fresh})==1,
            "source_sha_matches_before_after":before==after==sha,
            "status":"PCM_DISAGREEMENT_ACROSS_AUDIT_RUNS_CAUSE_NOT_ESTABLISHED"})
    db.close()
    result={"method":"historical cache PCM hash comparison followed by 3 fresh serial decodes",
        "limitations":"Historical audit signatures differ; identical fresh runs do not explain or erase earlier disagreement. No claim of universal fresh decode invariance.",
        "files":results}
    (directory/"decode_repeatability.json").write_text(json.dumps(result,ensure_ascii=False,sort_keys=True,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"stage":"repeatability","disagreement_groups":len(results),"files":results},ensure_ascii=False),flush=True)
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-dir",type=Path,required=True)
    parser.add_argument("--repeatability-only",action="store_true")
    arguments=parser.parse_args()
    if not arguments.repeatability_only:
        run(arguments.audit_dir)
    repeatability(arguments.audit_dir)
