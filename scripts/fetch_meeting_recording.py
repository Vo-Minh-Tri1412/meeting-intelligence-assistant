"""Acquire a registered meeting and apply its explicit private-remote sharing policy."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tomllib
import wave
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def save_receipt(folder, metadata):
    metadata["sha256"] = {p.name: digest(p) for p in sorted(folder.iterdir())
                           if p.is_file() and p.name != "receipt.json"}
    (folder / "receipt.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n",
                                         encoding="utf-8")


def verify(folder, entry):
    receipt = json.loads((folder / "receipt.json").read_text(encoding="utf-8"))
    if receipt["source"] != entry:
        raise ValueError("Source configuration changed; choose a new recording version")
    actual = {p.name for p in folder.iterdir() if p.is_file() and p.name != "receipt.json"}
    if actual != set(receipt["sha256"]):
        raise ValueError("Recording file inventory differs from its receipt")
    for filename, expected in receipt["sha256"].items():
        path = (folder / filename).resolve()
        if not path.is_relative_to(folder) or digest(path) != expected:
            raise ValueError(f"Integrity check failed: {filename}")
    return receipt


def private_drive_policy(policy):
    if not policy or not policy.get("enabled"):
        return None
    if (policy.get("remote") != "gdrive" or policy.get("scope") != "team-private"
            or not policy.get("authorization")):
        raise ValueError("Recording sharing requires explicit authorization for the private team gdrive remote")
    return "gdrive"


def register(folder, remote=None):
    subprocess.run([sys.executable, "-m", "dvc", "add", "--quiet",
                    folder.relative_to(ROOT).as_posix()], cwd=ROOT, check=True)
    pointer = folder.with_suffix(".dvc")
    value = yaml.safe_load(pointer.read_text(encoding="utf-8"))
    value["outs"][0]["push"] = remote is not None
    if remote is not None:
        value["outs"][0]["remote"] = remote
    else:
        value["outs"][0].pop("remote", None)
    pointer.write_text(yaml.safe_dump(value, sort_keys=False), encoding="utf-8")


def acquire(entry, verify_only=False, sharing_policy=None):
    remote = private_drive_policy(sharing_policy)
    raw, processed = [(ROOT / entry[k]).resolve() for k in ("raw_target", "processed_target")]
    if not raw.is_relative_to(ROOT / "data/raw/asr") or not processed.is_relative_to(ROOT / "data/processed/asr"):
        raise ValueError("Meeting recordings must stay inside the ASR DVC namespaces")
    if verify_only:
        source = verify(raw, entry)
        derived = verify(processed, entry)
        if derived["source_video_sha256"] != source["sha256"][source["video_file"]]:
            raise ValueError("Derived WAV points to a different source video")
        for folder in (raw, processed):
            output = yaml.safe_load(folder.with_suffix(".dvc").read_text())["outs"][0]
            if output.get("push") is not (remote is not None) or output.get("remote") != remote:
                raise ValueError("Recording pointer differs from its explicit sharing policy")
        print(f"Video and derived WAV verified; remote={remote or 'local-only'}")
        return

    if not shutil.which("ffmpeg"):
        raise ValueError("Install FFmpeg before acquiring the meeting")
    raw.mkdir(parents=True, exist_ok=True)
    processed.mkdir(parents=True, exist_ok=True)
    if not (raw / "receipt.json").exists():
        import yt_dlp
        from yt_dlp.version import __version__

        height = entry["max_video_height"]
        options = {
            "noplaylist": True, "js_runtimes": {"node": {}},
            "outtmpl": str(raw / "source.%(ext)s"),
            "format": f"bv*[height<={height}][ext=mp4]+ba[ext=m4a]/b[height<={height}][ext=mp4]/b[height<={height}]",
            "merge_output_format": "mp4", "noprogress": True,
        }
        with yt_dlp.YoutubeDL(options) as downloader:
            info = downloader.extract_info(entry["url"], download=True)
        if info["id"] != entry["video_id"] or abs(info["duration"] - entry["expected_duration_seconds"]) > 3:
            raise ValueError("Downloaded video does not match the registered meeting")
        videos = [p for p in raw.glob("source.*") if p.suffix in {".mp4", ".mkv", ".webm"}]
        if len(videos) != 1:
            raise ValueError("Expected exactly one completed video")
        metadata = {k: info.get(k) for k in ("id", "title", "uploader", "channel_id", "upload_date", "duration", "format_id", "license")}
        metadata["caption_origin"] = "youtube_auto; not human ground truth"
        try:
            caption_options = {**options, "skip_download": True, "writeautomaticsub": True,
                               "subtitleslangs": ["vi"], "subtitlesformat": "vtt"}
            with yt_dlp.YoutubeDL(caption_options) as downloader:
                downloader.extract_info(entry["url"], download=True)
            metadata["caption_status"] = "downloaded" if list(raw.glob("*.vi.vtt")) else "unavailable"
        except yt_dlp.utils.DownloadError:
            metadata["caption_status"] = "download_failed; video retained"
        save_receipt(raw, {"schema_version": "1.0", "source": entry, "video_file": videos[0].name,
                           "downloader": f"yt-dlp {__version__}", "metadata": metadata})
    source = verify(raw, entry)
    video = raw / source["video_file"]
    wav = processed / "audio_16k_mono.wav"
    if not (processed / "receipt.json").exists():
        if wav.exists():
            raise ValueError("Unregistered WAV already exists; preserve it and choose a new output version")
        command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-i", str(video),
                   "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)]
        subprocess.run(command, check=True)
        with wave.open(str(wav), "rb") as audio:
            duration = audio.getnframes() / audio.getframerate()
            if audio.getnchannels() != 1 or audio.getframerate() != 16000 or audio.getsampwidth() != 2:
                raise ValueError("Derived WAV does not match the 16 kHz mono PCM contract")
        if abs(duration - entry["expected_duration_seconds"]) > 3:
            raise ValueError("Derived WAV duration differs from the source meeting")
        version = subprocess.check_output(["ffmpeg", "-version"], text=True).splitlines()[0]
        save_receipt(processed, {"schema_version": "1.0", "source": entry, "duration_seconds": duration,
                                "source_video_sha256": digest(video), "ffmpeg": version,
                                "derivation": "ffmpeg -vn -ac 1 -ar 16000 -c:a pcm_s16le"})
    verify(processed, entry)
    register(raw, remote)
    register(processed, remote)
    print(f"Meeting ready: {video}\nASR WAV: {wav}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default="kncn_group5_20200110")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    config = tomllib.loads((ROOT / "configs/meeting_recordings.toml").read_text(encoding="utf-8"))
    entries = config["recordings"]
    if args.source not in entries:
        parser.error("Unknown registered recording")
    acquire(entries[args.source], args.verify, config.get("private_remote", {}).get(args.source))


if __name__ == "__main__":
    main()
