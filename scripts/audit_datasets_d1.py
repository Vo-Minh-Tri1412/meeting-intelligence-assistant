"""Non-destructive local dataset discovery/integrity audit. No inference.

Config supplies named roots/reference bases; source paths are never hardcoded.
Full hashing each run; decoder results cached by content hash + code/config/tool
version, never trusted from size/mtime alone. SQLite is an audit output only.
"""

import argparse
import collections
import concurrent.futures as futures
import csv
import hashlib
import json
import math
import os
import platform
import re
import sqlite3
import struct
import sys
import time
import unicodedata
from pathlib import Path

import numpy as np
import scipy
import soundfile as sf
from scipy.spatial import cKDTree

VERSION = "D1.1"
AUDIO = re.compile(r"\.(wav|mp3|flac|ogg|oga|opus|m4a|aac|aiff?|au|wma|mp4|webm)(?: \d+)?$", re.I)
TEXT = {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".rttm", ".ctm", ".srt", ".vtt"}
FRAME_SECONDS = .02
QUIET_RMS = .001


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def sha_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024*1024), b""):
            digest.update(block)
    return digest.hexdigest()


def text_info(text):
    normalized = unicodedata.normalize("NFC", text)
    flags = []
    if not text.strip():
        flags.append("EMPTY_TEXT")
    if "\ufffd" in text:
        flags.append("REPLACEMENT_CHARACTER")
    if normalized != text:
        flags.append("NON_NFC_TEXT")
    if any(ord(c) < 32 and c not in "\r\n\t" for c in text):
        flags.append("CONTROL_CHARACTER")
    return {"raw_text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "nfc_text_sha256": hashlib.sha256(normalized.encode("utf-8")).hexdigest(),
            "comparison_sha256": hashlib.sha256(" ".join(normalized.casefold().split()).encode()).hexdigest(),
            "characters": len(text), "words": len(text.split()), "issues": flags}


def read_text(path):
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "utf-16"):
        if encoding == "utf-16" and not raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            continue
        try:
            return raw.decode(encoding), encoding
        except UnicodeError:
            pass
    raise UnicodeError("not strict UTF-8/UTF-16; source left untouched")


def interval_issues(start, end, duration=None):
    try:
        start, end = float(start), float(end)
        if not math.isfinite(start) or not math.isfinite(end) or not 0 <= start < end:
            return ["INVALID_INTERVAL"]
        if duration is not None and end > duration+.02:
            return ["INTERVAL_OUT_OF_AUDIO"]
        return []
    except (TypeError, ValueError):
        return ["INVALID_INTERVAL"]


def utterance_intervals(value):
    """Observed FPT syntax: one or more start-end pairs, including exponents."""
    number = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?"
    pair = re.compile(rf"({number})\s*-\s*({number})")
    matches = list(pair.finditer(value))
    if not matches or pair.sub("", value).strip():
        raise ValueError("unsupported utterance interval syntax")
    return [[float(match[1]), float(match[2])] for match in matches]


def dataset_of(root, relative):
    if Path(relative).name.startswith("FPTOpenSpeechData_"):
        return "FPT_Open_Speech_local"
    if root == "pilot" and AUDIO.search(relative):
        return "Pilot_clean_derived" if "wav_clean/" in relative else "Pilot_mixed_derived"
    if AUDIO.search(relative):
        return "Local_unattributed_audio"
    return "Metadata_and_notes"


def discover(roots):
    """Do not follow symlinks/junctions or enumerate outside named scope."""
    for name, base in sorted(roots.items()):
        stack = [base]
        while stack:
            directory = stack.pop()
            try:
                entries = sorted(os.scandir(directory), key=lambda entry: entry.name)
            except OSError as exc:
                yield {"id": name+":"+directory.relative_to(base).as_posix(), "root": name,
                       "path": directory.relative_to(base).as_posix(), "kind": "directory_error",
                       "error": type(exc).__name__}
                continue
            for entry in entries:
                path = Path(entry.path)
                rel = path.relative_to(base).as_posix()
                if "__pycache__" in path.parts:
                    # Cache files are still inventoried; no recursion into a
                    # Python runtime/cache directory is necessary for data.
                    pass
                try:
                    stat = entry.stat(follow_symlinks=False)
                    reparse = entry.is_symlink() or bool(getattr(stat, "st_file_attributes", 0) & 1024)
                    if entry.is_dir(follow_symlinks=False) and not reparse:
                        stack.append(path)
                        continue
                    yield {"id": name+":"+rel, "root": name, "path": rel,
                           "kind": "link" if reparse else "audio" if AUDIO.search(rel) else "metadata",
                           "dataset": dataset_of(name, rel), "size": stat.st_size,
                           "mtime_ns": stat.st_mtime_ns, "extension": path.suffix.lower(),
                           "hardlink_identity": f"{stat.st_dev}:{stat.st_ino}" if stat.st_nlink > 1 else None}
                except OSError as exc:
                    yield {"id": name+":"+rel, "root": name, "path": rel,
                           "kind": "stat_error", "error": type(exc).__name__}


def hash_item(item, roots):
    result = dict(item)
    if result["kind"] in ("link", "stat_error", "directory_error"):
        return result
    path = roots[item["root"]]/item["path"]
    try:
        result["sha256"] = sha_file(path)
        after = path.stat()
        if (after.st_size, after.st_mtime_ns) != (item["size"], item["mtime_ns"]):
            result["error"] = "SOURCE_CHANGED_DURING_HASH"
    except OSError as exc:
        result["error"] = type(exc).__name__
    return result


def bounded_map(pool, function, values, width):
    iterator, pending = iter(values), set()
    while True:
        while len(pending) < width:
            try:
                pending.add(pool.submit(function, next(iterator)))
            except StopIteration:
                break
        if not pending:
            return
        done, pending = futures.wait(pending, return_when=futures.FIRST_COMPLETED)
        for job in done:
            yield job.result()


def decode_audio(path):
    """Read every sample in bounded blocks. Indicators are not speech labels."""
    try:
        with sf.SoundFile(path) as handle:
            sr, channels, declared = handle.samplerate, handle.channels, handle.frames
            result = {"status": "decoded", "sample_rate": sr, "channels": channels,
                      "container": handle.format, "codec": handle.subtype,
                      "declared_samples": declared, "bit_depth": {"PCM_16": 16, "PCM_24": 24,
                        "PCM_32": 32, "PCM_U8": 8, "PCM_S8": 8}.get(handle.subtype)}
            digest = hashlib.sha256(struct.pack("<II", sr, channels))
            total = bad = clipped = zero = 0
            peak = 0.
            sums = np.zeros(channels, dtype=np.float64)
            win = max(1, round(sr*FRAME_SECONDS))
            carry = np.empty((0, channels), dtype=np.float32)
            energy_sum, energy_count = np.zeros(32), np.zeros(32)
            quiet_count = frame_count = longest = run = 0
            for block in handle.blocks(blocksize=65536, dtype="float32", always_2d=True):
                digest.update(np.ascontiguousarray(block, dtype="<f4").tobytes())
                total += len(block)
                valid = np.isfinite(block)
                bad += int((~valid).sum())
                safe = np.where(valid, block, 0).astype(np.float64)
                peak = max(peak, float(np.abs(safe).max(initial=0)))
                clipped += int((np.abs(safe) >= .999).sum())
                zero += int((np.abs(safe) <= 1e-8).sum())
                sums += np.square(safe).sum(axis=0)
                data = np.concatenate((carry, block))
                n = len(data)//win
                if n:
                    rms = np.sqrt(np.square(data[:n*win].astype(np.float64)).reshape(n, -1).mean(axis=1))
                    rms = np.nan_to_num(rms, nan=0., posinf=0., neginf=0.)
                    bins = np.minimum(31, (np.arange(frame_count, frame_count+n)*win*32/max(1, declared)).astype(int))
                    np.add.at(energy_sum, bins, rms)
                    np.add.at(energy_count, bins, 1)
                    for quiet in rms < QUIET_RMS:
                        run = run+1 if quiet else 0
                        longest = max(longest, run)
                        quiet_count += int(quiet)
                    frame_count += n
                carry = data[n*win:].copy()
            digest.update(struct.pack("<Q", total))
            duration = total/sr
            channel_rms = np.sqrt(sums/max(total, 1))
            rms = float(np.sqrt(sums.sum()/max(1, total*channels)))
            fingerprint = np.log10(np.divide(energy_sum, np.maximum(energy_count, 1))+1e-9)
            fingerprint -= fingerprint.mean()
            norm = float(np.linalg.norm(fingerprint))
            issues = []
            if total == 0:
                issues.append("ZERO_SAMPLES")
            if bad:
                issues.append("NONFINITE_SAMPLES")
            if abs(total-declared) > max(1, .02*sr):
                issues.append("HEADER_DECODE_FRAME_MISMATCH")
            if clipped/max(1, total*channels) > .01:
                issues.append("HIGH_PEAK_OR_CLIPPING_CANDIDATE")
            if peak > 1.01:
                issues.append("RANGE_OVERSHOOT_INDICATOR")
            if rms < .0031623:
                issues.append("QUIET_RECORDING_INDICATOR")
            if longest*FRAME_SECONDS >= 1:
                issues.append("EXTENDED_QUIET_INDICATOR")
            if channels > 1 and 20*math.log10(max(channel_rms.max(), 1e-12)/max(channel_rms.min(), 1e-12)) > 20:
                issues.append("CHANNEL_IMBALANCE_INDICATOR")
            if duration < .1 or duration > 1800:
                issues.append("UNUSUAL_DURATION_INDICATOR")
            result.update(samples=total, duration_s=duration, decoded_sha256=digest.hexdigest(),
                          nonfinite_samples=bad, peak=peak, rms=rms,
                          channel_rms=channel_rms.tolist(), clipping_ratio=clipped/max(1, total*channels),
                          exact_zero_ratio=zero/max(1, total*channels),
                          quiet_frame_ratio=quiet_count/max(frame_count, 1),
                          longest_quiet_s=longest*FRAME_SECONDS, issues=issues,
                          fingerprint=(fingerprint/norm).tolist() if norm > 1e-6 else None)
            if bad or not total:
                result["status"] = "invalid"
            return result
    except (RuntimeError, OSError, ValueError) as exc:
        return {"status": "unable_to_verify" if path.suffix.lower() in (".m4a", ".wma", ".mp4", ".webm")
                else "invalid", "error_type": type(exc).__name__,
                "error": str(exc).replace(str(path), "<source_audio>"), "issues": ["DECODE_FAILED"]}


def resolve_reference(raw, source, root_name, roots, bases):
    if not raw:
        return None, "EMPTY_REFERENCE"
    base = Path(bases[root_name]) if root_name in bases else source.parent
    candidate = (base/raw).resolve()
    for key, root in roots.items():
        try:
            rel = candidate.relative_to(root)
            if candidate.is_file():
                return key+":"+rel.as_posix(), None
            return None, "REFERENCE_FILE_MISSING"
        except ValueError:
            continue
    return None, "REFERENCE_OUTSIDE_DECLARED_SCOPE"


def audit(config, output, workers=4):
    started = time.perf_counter()
    roots = {key: Path(value).resolve() for key, value in config["roots"].items()}
    if any(not re.fullmatch(r"[a-zA-Z0-9_-]+", key) for key in roots):
        raise ValueError("root names must be portable identifiers")
    output = output.resolve()
    if any(output.is_relative_to(root) or root.is_relative_to(output) for root in roots.values()):
        raise ValueError("audit output must be separate from source roots")
    output.mkdir(parents=True, exist_ok=True)
    environment = {"roots": {k: str(v) for k, v in roots.items()}, "config": config,
                   "python": sys.version, "platform": platform.platform(), "numpy": np.__version__,
                   "scipy": scipy.__version__, "soundfile": sf.__version__,
                   "libsndfile": sf.__libsndfile_version__, "audit_version": VERSION,
                   "script_sha256": sha_file(Path(__file__)), "workers": workers}
    signature = hashlib.sha256(dumps({k: environment[k] for k in (
        "audit_version", "script_sha256", "soundfile", "libsndfile", "numpy")}).encode()).hexdigest()
    (output/"environment.json").write_text(dumps(environment)+"\n", encoding="utf-8")
    db = sqlite3.connect(output/"audit.sqlite")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS decode_cache(sha TEXT, version TEXT, result TEXT,
            PRIMARY KEY(sha,version));
        DROP TABLE IF EXISTS files;
        CREATE TABLE files(id TEXT PRIMARY KEY,root TEXT,path TEXT,kind TEXT,sha TEXT,meta TEXT);
        CREATE INDEX file_hash ON files(sha);
        CREATE TABLE IF NOT EXISTS annotations(id TEXT,source TEXT,line INTEGER,target TEXT,record TEXT);
        CREATE INDEX IF NOT EXISTS annotation_location ON annotations(source,line);
        DELETE FROM annotations;
    """)
    total = 0
    with futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for item in bounded_map(pool, lambda row: hash_item(row, roots), discover(roots), workers*2):
            db.execute("INSERT INTO files VALUES(?,?,?,?,?,?)", (item["id"], item["root"], item["path"],
                item["kind"], item.get("sha256"), dumps(item)))
            total += 1
            if total % 5000 == 0:
                db.commit()
                print(dumps({"stage": "hash", "files": total}), flush=True)
    db.commit()
    jobs = list(db.execute("SELECT sha,MIN(id) FROM files WHERE kind='audio' AND sha IS NOT NULL GROUP BY sha ORDER BY sha"))
    pending_jobs, cached = [], 0
    for sha, identity in jobs:
        if db.execute("SELECT 1 FROM decode_cache WHERE sha=? AND version=?", (sha, signature)).fetchone():
            cached += 1
        else:
            pending_jobs.append((sha, identity))
    def decode_job(job):
        sha, identity = job
        key, rel = identity.split(":", 1)
        path = roots[key]/rel
        try:
            original = json.loads(db_meta[identity])
            before = path.stat()
            if (before.st_size,before.st_mtime_ns) != (original["size"],original["mtime_ns"]):
                return sha,{"status":"unable_to_verify","issues":["SOURCE_CHANGED_BEFORE_DECODE"]}
            result = decode_audio(path)
            after = path.stat()
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                result = {"status": "unable_to_verify", "issues": ["SOURCE_CHANGED_DURING_DECODE"]}
        except Exception as exc:
            result={"status":"unable_to_verify","issues":["DECODE_EXCEPTION"],"error_type":type(exc).__name__}
        return sha, result
    db_meta = {identity:meta for identity,meta in db.execute("SELECT id,meta FROM files WHERE kind='audio'")}
    decoded = 0
    with futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for sha, result in bounded_map(pool, decode_job, pending_jobs, workers*2):
            db.execute("INSERT OR REPLACE INTO decode_cache VALUES(?,?,?)", (sha, signature, dumps(result)))
            decoded += 1
            if decoded % 1000 == 0:
                db.commit()
                print(dumps({"stage": "decode_unique_content", "done": decoded, "total": len(pending_jobs)}), flush=True)
    db.commit()
    files = {row[0]: json.loads(row[1]) for row in db.execute("SELECT id,meta FROM files ORDER BY id")}
    decodes = {sha: json.loads(result) for sha, result in db.execute(
        "SELECT sha,result FROM decode_cache WHERE version=?", (signature,))}
    by_name = collections.defaultdict(list)
    for identity, item in files.items():
        by_name[Path(item["path"]).name].append(identity)
    annotations, table_audit = collections.defaultdict(list), []
    def add_annotation(source_id, line, target, record):
        record.update(source=source_id, line=line, target=target,
                      content_verification="NOT_VERIFIED", rights="LICENSE_REVIEW_REQUIRED")
        db.execute("INSERT INTO annotations VALUES(?,?,?,?,?)", (source_id+":"+str(line),source_id,line,target,dumps(record)))
        if target:
            annotations[target].append(record)
    for identity, item in files.items():
        if item["kind"] != "metadata" or Path(item["path"]).suffix.lower() not in TEXT:
            continue
        source = roots[item["root"]]/item["path"]
        try:
            text, encoding = read_text(source)
            item["text_encoding"] = encoding
            item["text_structure"] = {k:v for k,v in text_info(text).items() if k not in ("comparison_sha256",)}
            name = source.name
            if name == "transcriptAll.txt":
                for number, line in enumerate(text.splitlines(), 1):
                    if not line.strip():
                        continue
                    parts = line.split("|")
                    if len(parts) < 3:
                        add_annotation(identity, number, None, {"issues":["INVALID_TRANSCRIPT_ROW"],"type":"utterance"})
                        continue
                    filename, raw, interval = (s.strip() for s in parts[:3])
                    targets = by_name.get(filename, [])
                    target = targets[0] if len(targets) == 1 else None
                    info = text_info(raw)
                    try:
                        bounds = utterance_intervals(interval)
                    except ValueError:
                        bounds = []
                    if bounds:
                        info.update(start_s=bounds[0][0], end_s=bounds[-1][1], intervals_s=bounds,
                                    time_unit="seconds", interval_granularity="utterance_group_not_word_alignment")
                        duration = decodes.get(files[target].get("sha256"), {}).get("duration_s") if target else None
                        for start, end in bounds:
                            info["issues"] += interval_issues(start, end, duration)
                        for previous, current in zip(bounds, bounds[1:]):
                            if current[0] < previous[1]:
                                info["issues"].append("ANNOTATION_OVERLAP")
                            elif current[0] > previous[1]:
                                info["issues"].append("ANNOTATION_GAP")
                    else:
                        info["issues"].append("UNPARSED_TRANSCRIPT_INTERVAL")
                    if not target:
                        info["issues"].append("TRANSCRIPT_TARGET_MISSING_OR_AMBIGUOUS")
                    if raw.casefold() == "-n":
                        info["issues"].append("NO_SPEECH_LABEL_REQUIRES_LISTENING")
                    elif "-n" in raw.casefold():
                        info["issues"].append("INLINE_NOISE_MARKER")
                    info.update(type="utterance", filename=filename, raw_text_location="source line, column 2; original not rewritten")
                    add_annotation(identity, number, target, info)
            elif source.suffix.lower() in (".jsonl", ".csv", ".tsv", ".rttm", ".ctm", ".srt", ".vtt"):
                rows = parse_table(source, text)
                table_audit.append({"source": identity, "rows":len(rows), "format": source.suffix,
                                    "status":"parsed", "text_verification":"NOT_VERIFIED"})
                groups = collections.defaultdict(list)
                for number, row in enumerate(rows, 1):
                    raw_path = row.get("audio_path", row.get("wav_rel_path", ""))
                    target, error = resolve_reference(raw_path, source, item["root"], roots,
                        config.get("reference_bases", {})) if raw_path else (None, None)
                    if not target and row.get("excerpt_id"):
                        candidates = [key for key in by_name.get(row["excerpt_id"]+".wav", [])
                                      if "/wav/" in "/"+files[key]["path"]]
                        if len(candidates)==1:
                            target = candidates[0]
                    info = {"type":"manifest" if raw_path else "interval" if "start_time_s" in row else "table",
                            "issues":[error] if error else [], "split":row.get("split"),
                            "sample_id":row.get("sample_id", row.get("excerpt_id")),
                            "speaker_id":row.get("speaker_id"), "category_claim":row.get("category",row.get("scenario")),
                            "reference_kind":"prediction" if "prediction" in name else "template" if "template" in name
                                else "energy_pseudolabel" if name=="clean_ground_truth.csv" else "model_preannotation" if "preannotation" in name else "unverified_reference",
                            "source_utterances":row.get("source_utterances", "").split("|") if row.get("source_utterances") else []}
                    if "reference_text" in row:
                        info.update(text_info(row["reference_text"]))
                        if error:
                            info["issues"].append(error)
                    if raw_path:
                        info["declared_audio_path"] = raw_path if not Path(raw_path).is_absolute() else "<absolute reference redacted>"
                    duration = decodes.get(files[target].get("sha256"), {}).get("duration_s") if target else None
                    if "start_time_s" in row:
                        info["issues"] += interval_issues(row["start_time_s"], row["end_time_s"], duration)
                        info.update(start_s=row["start_time_s"],end_s=row["end_time_s"],time_unit="seconds",label=row.get("label"))
                        groups[target].append(info)
                    if row.get("label", "").startswith("REPLACE_WITH"):
                        info["issues"].append("UNFILLED_ANNOTATION_TEMPLATE")
                    if target and row.get("sample_rate"):
                        if int(row["sample_rate"]) != decodes.get(files[target].get("sha256"),{}).get("sample_rate"):
                            info["issues"].append("MANIFEST_SAMPLE_RATE_MISMATCH")
                    if target and row.get("duration_s") and duration is not None:
                        if "start_time_s" in row:
                            expected = float(row["end_time_s"])-float(row["start_time_s"])
                            info["declared_segment_duration_s"] = float(row["duration_s"])
                            if abs(float(row["duration_s"])-expected) > .05:
                                info["issues"].append("SEGMENT_DURATION_MISMATCH")
                        elif abs(float(row["duration_s"])-duration) > .05:
                            info["issues"].append("MANIFEST_DURATION_MISMATCH")
                    add_annotation(identity, number, target, info)
                for target, intervals in groups.items():
                    previous = None
                    for value in intervals:
                        try:
                            left, right = float(value["start_s"]),float(value["end_s"])
                            if previous is not None and abs(left-previous) > .001:
                                value["issues"].append("ANNOTATION_GAP" if left>previous else "ANNOTATION_OVERLAP")
                            previous=right
                        except (ValueError,TypeError):
                            pass
            elif source.suffix.lower() == ".json":
                json.loads(text)
        except (OSError, ValueError, UnicodeError, KeyError, IndexError, TypeError) as exc:
            item["annotation_error"] = type(exc).__name__+": "+str(exc).replace(str(source), "<annotation>")
            table_audit.append({"source":identity,"status":"invalid_or_unsupported_annotation", "error":item["annotation_error"]})
    # Persist possible gap/overlap additions made after interval grouping.
    for target, records in annotations.items():
        for record in records:
            db.execute("UPDATE annotations SET record=? WHERE source=? AND line=?", (dumps(record),record["source"],record["line"]))
    db.commit()
    return finish_audit(db, files, decodes, annotations, table_audit, output, roots,
                        {"hashed_files":total,"unique_audio_hashes":len(jobs),"decoded_new":decoded,
                         "decoded_cache_reused":cached,"elapsed_s":time.perf_counter()-started,
                         "seed":config.get("seed", 20261106),"review_target":config.get("review_target",160)})


def parse_table(path, text):
    if path.suffix.lower() == ".jsonl":
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    if path.suffix.lower() in (".csv", ".tsv"):
        return list(csv.DictReader(text.splitlines(), delimiter="\t" if path.suffix.lower()==".tsv" else ","))
    if path.suffix.lower() in (".rttm", ".ctm"):
        result=[]
        for line in text.splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            p=line.split()
            index=3 if path.suffix.lower()==".rttm" else 2
            result.append({"sample_id":p[1] if index==3 else p[0],"start_time_s":p[index],
                "end_time_s":float(p[index])+float(p[index+1]),"speaker_id":p[7] if index==3 else None,
                "label":p[4] if index==2 else "SPEAKER"})
        return result
    # Subtitle cues are structural utterance intervals; not word alignment.
    result=[]
    for left,right in re.findall(r"(\d{2}:\d{2}:\d{2}[,.]\d+)\s+-->\s+(\d{2}:\d{2}:\d{2}[,.]\d+)",text):
        def seconds(value):
            h,m,s=value.replace(",", ".").split(":")
            return int(h)*3600+int(m)*60+float(s)
        result.append({"start_time_s":seconds(left),"end_time_s":seconds(right),"label":"SUBTITLE_CUE"})
    if text.strip() and not result:
        raise ValueError("no supported timestamp cue; time format not guessed")
    return result


def finish_audit(db, files, decodes, annotations, tables, output, roots, execution):
    groups=collections.defaultdict(list)
    decoded_groups=collections.defaultdict(list)
    for identity,item in files.items():
        if item.get("sha256"):
            groups[item["sha256"]].append(identity)
    duplicates=[]
    for sha,ids in sorted(groups.items()):
        if len(ids)>1:
            canonical=min(ids,key=lambda key:(bool(re.search(r"\.mp3 \d+$",files[key]["path"])),key))
            duplicates.append({"kind":"exact_binary","sha256":sha,"canonical":canonical,"members":sorted(ids)})
            for identity in ids:
                files[identity]["binary_canonical"]=canonical
    rows=[]
    decisions=collections.Counter()
    findings=[]
    for identity,item in sorted(files.items()):
        item=dict(item)
        item.setdefault("dataset", "Unverifiable_scope_entry")
        audio=decodes.get(item.get("sha256"),{}) if item["kind"]=="audio" else {}
        if audio.get("decoded_sha256"):
            decoded_groups[audio["decoded_sha256"]].append(identity)
        own=annotations.get(identity,[])
        canonical=item.get("binary_canonical",identity)
        inherited=annotations.get(canonical,[]) if canonical!=identity else []
        refs=[r for r in own+inherited if r.get("raw_text_sha256")]
        intervals=[r for r in own+inherited if "start_s" in r]
        flags=list(audio.get("issues",[]))
        if re.search(r"\.mp3 \d+$",item["path"]):
            flags.append("NONSTANDARD_MEDIA_EXTENSION")
        for ref in own+inherited:
            flags.extend(ref.get("issues",[]))
        if item.get("error"):
            flags.append(item["error"])
        if item.get("annotation_error"):
            flags.append("ANNOTATION_PARSE_FAILED")
        splits=sorted({r["split"] for r in own+inherited if r.get("split")})
        if len(splits)>1:
            flags.append("MULTIPLE_EXPLICIT_SPLITS")
        if item["kind"]=="audio" and not refs:
            flags.append("MISSING_TRANSCRIPT")
        if item["kind"]!="audio":
            decision="NOT_VERIFIED" if item.get("annotation_error") or item["kind"]!="metadata" else "CONDITIONALLY_USABLE"
        elif audio.get("status")=="invalid":
            decision="EXCLUDED"
        elif audio.get("status")!="decoded":
            decision="NOT_VERIFIED"
        elif canonical!=identity:
            decision="EXCLUDED"
            flags.append("DUPLICATE_COPY_NOT_INDEPENDENT_SAMPLE")
        elif (any(flag in flags for flag in ["INVALID_INTERVAL","INTERVAL_OUT_OF_AUDIO","REPLACEMENT_CHARACTER","UNFILLED_ANNOTATION_TEMPLATE","NO_SPEECH_LABEL_REQUIRES_LISTENING"])
              or "011477.mp3" in item["path"]):
            decision="QUARANTINED"
        else:
            decision="CONDITIONALLY_USABLE"
        item.update(audio={k:v for k,v in audio.items() if k!="fingerprint"},
            annotations={"transcript_available":bool(refs),"references":[{"source":r["source"],"line":r["line"],
                "raw_text_sha256":r["raw_text_sha256"],"comparison_sha256":r["comparison_sha256"]} for r in refs],
                "interval_records":len(intervals),"granularity":"utterance_or_speech_activity" if intervals else "none",
                "speaker_annotation_available":any(r.get("speaker_id") for r in own+inherited),
                "content_accuracy":"NOT_VERIFIED", "raw_text_policy":"raw text remains at original source; hashes/line references only"},
            splits=splits or ["UNSPECIFIED"], warnings=sorted(set(flags)), decision=decision,
            rights="LICENSE_REVIEW_REQUIRED", contamination="UNKNOWN: see provenance review",
            permitted_audit_uses=["decode_io", "stream_chunk_smoke"] if audio.get("status")=="decoded" else [],
            blocked_scored_uses=["independent_generalization", "DER", "real_meeting_endurance"],
            taxonomy={"language":"Vietnamese_SOURCE_CLAIM" if item["dataset"]!="Local_unattributed_audio" else "UNKNOWN",
                      "accent":"UNKNOWN","speaker_count":"UNKNOWN","overlap_speech":"UNKNOWN",
                      "domain":"synthetic_mixture_SOURCE_CLAIM" if "Pilot" in item["dataset"] else "UNKNOWN"})
        decisions[decision]+=1
        if item["warnings"]:
            findings.append({"id":identity,"warnings":item["warnings"],"decision":decision})
        rows.append(item)
    for sha,ids in sorted(decoded_groups.items()):
        unique={files[i].get("sha256") for i in ids}
        if len(unique)>1:
            duplicates.append({"kind":"exact_decoded_float32","decoded_sha256":sha,"members":sorted(ids)})
    # Conservative near-duplicate shortlist over unique binary contents; energy
    # shape is not a fingerprint proving speech equivalence.
    features=[]
    identities=[]
    for sha,ids in sorted(groups.items()):
        audio=decodes.get(sha,{})
        if audio.get("status")=="decoded" and audio.get("fingerprint") is not None and audio.get("duration_s",0)>.1:
            features.append(audio["fingerprint"])
            identities.append(min(ids))
    if len(features)>1:
        tree=cKDTree(np.asarray(features))
        distances,neighbors=tree.query(features,k=min(4,len(features)))
        seen=set()
        for i in range(len(features)):
            for distance,j in zip(np.atleast_1d(distances[i])[1:],np.atleast_1d(neighbors[i])[1:]):
                pair=tuple(sorted((identities[i],identities[int(j)])))
                if pair in seen or distance>.025:
                    continue
                a=decodes[files[pair[0]]["sha256"]]
                b=decodes[files[pair[1]]["sha256"]]
                if min(a["duration_s"],b["duration_s"])/max(a["duration_s"],b["duration_s"]) >= .985:
                    seen.add(pair)
                    duplicates.append({"kind":"near_candidate_energy_shape","members":list(pair),
                        "distance":float(distance),"status":"MANUAL_REVIEW_NOT_PROVEN_DUPLICATE"})
    # Transcript identities / source relation evidence, independent of audio equality.
    annotation_rows=[json.loads(r[0]) for r in db.execute("SELECT record FROM annotations ORDER BY source,line")]
    id_groups=collections.defaultdict(list)
    transcript_ids=collections.defaultdict(list)
    label_groups=collections.defaultdict(list)
    relation_splits=collections.defaultdict(set)
    for row in annotation_rows:
        if row.get("filename"):
            transcript_ids[row["filename"]].append(row)
        if row.get("type")=="utterance" and row.get("comparison_sha256"):
            label_groups[row["comparison_sha256"]].append(row)
        if row.get("sample_id") and row.get("type")=="manifest":
            id_groups[row["sample_id"]].append(row)
        for source in row.get("source_utterances",[]):
            if row.get("split"):
                relation_splits[source].add(row["split"])
    split_audit={"duplicate_manifest_ids":[{"sample_id":k,"locations":[{"source":r["source"],"line":r["line"]} for r in v]}
                    for k,v in sorted(id_groups.items()) if len(v)>1],
        "duplicate_transcript_ids":[{"filename":k,"lines":[r["line"] for r in v]} for k,v in sorted(transcript_ids.items()) if len(v)>1],
        "derived_source_cross_split":[{"source_utterance":k,"splits":sorted(v)} for k,v in sorted(relation_splits.items()) if len(v)>1],
        "speaker_session_independence":"NOT_VERIFIED", "near_duplicate_method":"32-bin log-RMS shape, top-3 neighbors, distance<=0.025, duration ratio>=0.985; candidates only"}
    datasets={}
    for dataset in sorted({r["dataset"] for r in rows if "dataset" in r}):
        subset=[r for r in rows if r.get("dataset")==dataset]
        audio=[r for r in subset if r["kind"]=="audio"]
        unique={r.get("binary_canonical",r["id"]):r for r in audio}
        valid=[r for r in unique.values() if r["audio"].get("status")=="decoded"]
        durations=[r["audio"]["duration_s"] for r in valid]
        datasets[dataset]={"files":len(subset),"audio_files":len(audio),"unique_binary_audio":len(unique),
            "unique_decodable_audio":len(valid),"stored_audio_duration_s":sum(r["audio"].get("duration_s",0) for r in audio),
            "unique_usable_duration_s":sum(durations),
            "duration_distribution_s":dict(zip(["min","p25","median","p75","p95","max"],np.percentile(durations,[0,25,50,75,95,100]).tolist())) if durations else {},
            "sample_rates":dict(collections.Counter(str(r["audio"].get("sample_rate")) for r in audio)),
            "channels":dict(collections.Counter(str(r["audio"].get("channels")) for r in audio)),
            "decoding_status":dict(collections.Counter(r["audio"].get("status","NOT_VERIFIED") for r in audio)),
            "transcripts":sum(r["annotations"]["transcript_available"] for r in audio),
            "speaker_annotations":sum(r["annotations"]["speaker_annotation_available"] for r in audio),
            "decision_counts":dict(collections.Counter(r["decision"] for r in subset)),
            "decision":"NOT_VERIFIED" if not valid else "CONDITIONALLY_USABLE",
            "content_accuracy":"NOT_VERIFIED","rights":"LICENSE_REVIEW_REQUIRED"}
    unique_rows=[r for r in rows if r["kind"]=="audio" and r.get("binary_canonical",r["id"])==r["id"]]
    selected={}
    # Ensure every dataset and explicit split, duration and indicator stratum is
    # represented, then fill reproducibly. No listening/review is fabricated.
    strata=collections.defaultdict(list)
    for row in unique_rows:
        dur=row["audio"].get("duration_s",0)
        band="short" if dur<2 else "medium" if dur<8 else "long"
        stratum=(row["dataset"],tuple(row["splits"]),band, bool(row["warnings"]))
        strata[stratum].append(row)
    def rank(row):
        return hashlib.sha256((str(execution["seed"])+row["id"]).encode()).hexdigest()
    for _, values in sorted(strata.items(),key=lambda p:str(p[0])):
        for row in sorted(values,key=rank)[:3]:
            selected[row["id"]]=row
    for row in unique_rows:
        if "Pilot" in row["dataset"] or "011477.mp3" in row["path"] or "NO_SPEECH_LABEL_REQUIRES_LISTENING" in row["warnings"]:
            selected[row["id"]]=row
    for row in sorted(unique_rows,key=rank):
        if len(selected)>=execution["review_target"]:
            break
        selected[row["id"]]=row
    review=[{"id":r["id"],"dataset":r["dataset"],"split":r["splits"],
        "duration_s":r["audio"].get("duration_s"),"warnings":r["warnings"],
        "transcript_references":r["annotations"]["references"],
        "selection_seed":execution["seed"],"method":"STRUCTURAL_AND_SIGNAL_INSPECTION_ONLY",
        "listening_status":"PENDING_AUTHORIZED_HUMAN_REVIEW", "content_accuracy":"NOT_VERIFIED"}
        for r in sorted(selected.values(),key=lambda r:r["id"])]
    for name,values in [("inventory.jsonl",rows),("integrity_findings.jsonl",findings),
                        ("annotations.jsonl",annotation_rows),("duplicates.jsonl",duplicates),("review_queue.jsonl",review),
                        ("repeated_labels.jsonl",[{"comparison_sha256":key,"status":"IDENTICAL_TEXT_NOT_PROOF_OF_DUPLICATE_AUDIO",
                            "locations":[{"source":r["source"],"line":r["line"],"target":r["target"]} for r in records]}
                            for key,records in sorted(label_groups.items()) if len(records)>1])]:
        with (output/name).open("w",encoding="utf-8",newline="\n") as handle:
            for value in values:
                handle.write(dumps(value)+"\n")
    changed=[]
    for row in rows:
        if row["kind"] not in ("audio","metadata") or "size" not in row:
            continue
        try:
            stat=(roots[row["root"]]/row["path"]).stat()
            if (stat.st_size,stat.st_mtime_ns)!=(row["size"],row["mtime_ns"]):
                changed.append(row["id"])
        except OSError:
            changed.append(row["id"])
    summary={"files":len(rows),"datasets":datasets,"decision_counts_all_files":dict(decisions),
        "duplicate_groups":dict(collections.Counter(r["kind"] for r in duplicates)),
        "annotation_rows":len(annotation_rows),"table_audit":tables,"split_audit":split_audit,
        "review_queue":len(review),"execution":execution,
        "source_state_after_audit":{"files_changed_size_or_mtime":len(changed),"changed_ids":changed},
        "limitations":["No ASR or diarization inference; no listening occurred",
            "Successful decode does not prove absence of every codec artifact or correct transcript",
            "Near-duplicate shortlist is heuristic and not exhaustive", "Speaker/session independence and training contamination require separate evidence"]}
    (output/"summary.json").write_text(dumps(summary)+"\n",encoding="utf-8")
    (output/"dataset_decisions.json").write_text(dumps(datasets)+"\n",encoding="utf-8")
    (output/"split_audit.json").write_text(dumps(split_audit)+"\n",encoding="utf-8")
    db.close()
    print(dumps({"stage":"complete","files":len(rows),"audio_files":sum(r["kind"]=="audio" for r in rows),
                 "unique_decoded_new":execution["decoded_new"],"cache_reused":execution["decoded_cache_reused"]}),flush=True)
    return summary


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--workers",type=int,default=4)
    args=parser.parse_args()
    if not 1<=args.workers<=8:
        parser.error("workers must be between 1 and 8")
    audit(json.loads(args.config.read_text(encoding="utf-8")),args.output,args.workers)
