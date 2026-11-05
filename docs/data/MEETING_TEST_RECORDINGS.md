# Full-meeting evaluation recordings

Registry: `configs/meeting_recordings.toml`. These recordings are held out for integration
testing. Training remains disabled. Source/acquisition facts remain immutable; the separate
`private_remote` policy records the owner's authorization to upload this fixture to the
existing private team Google Drive DVC remote on 2026-11-06.

## KNCN group 5 — 2020-01-10

- Source: [Họp nhóm 5 làm báo cáo cuối khóa KNCN CĐT13A](https://www.youtube.com/watch?v=2DKM1Vu6F1k).
- Publisher: Kỹ Năng Chuyên Nghiệp Dành Cho Kỹ Sư ĐHCĐT13A; source video ID `2DKM1Vu6F1k`.
- The description dates the meeting to 2020-01-10. Upload date is 2024-10-08; these are distinct.
  An exact meeting start time/timezone has not been established.
- Advertised duration: 21:20. Downloaded media duration: about 1279.745 seconds.
- Original MP4: H.264, 1280×720, AAC stereo 44.1 kHz, 299,884,998 bytes.
- Original MP4 SHA-256: `e51bab30daad68a91fba1174a593474d76f033326b02a5709bfed70c20609adc`.
- Derived WAV: PCM 16-bit, 16 kHz mono, 40,951,904 bytes.
- WAV SHA-256: `95eda431e945930f4fd66db5de633d830bc4d7cf1e0cc4905384104c9aa379d5`.

The video and Vietnamese automatic VTT captions live under
`data/raw/asr/meeting_recordings/kncn_group5_20200110/`.
The WAV lives under `data/processed/asr/meeting_recordings/kncn_group5_20200110/`.
Both folders include SHA-256 receipts and adjacent DVC pointers targeting `gdrive`. Source/derived
payloads stay outside Git. The acquisition script preserves the source ID, selected format,
tool versions and conversion link, and `--verify` checks all receipt hashes.

## Verified Google Drive transfer — 2026-11-06

Video, Vietnamese automatic subtitles, derived WAV and both receipts have been uploaded to
the configured [meeting-intelligence-data folder](https://drive.google.com/drive/folders/14R6kkHOmvNQ1ZVZ2FjrZFY21PldDu5-l).
DVC uploaded seven cache objects, including the two directory manifests. A disposable repo
with an empty workspace and a separate fresh cache fetched all seven objects and restored
all five files. MP4/VTT/WAV SHA-256 values matched the acquisition receipts, and both restored
receipts matched the originals byte-for-byte. Cloud status reports the cache and remote in sync.

The sharing policy enables `push: true` only for these two pointers and pins them to `remote: gdrive`.
It does not grant public redistribution or change other datasets' upload/training policies.
DVC stores content-addressed cache objects in Drive, rather than a normal named-video folder.

After updating Git and configuring local Drive OAuth/folder access:

```powershell
uv run --locked --group data dvc pull -r gdrive data/raw/asr/meeting_recordings/kncn_group5_20200110.dvc data/processed/asr/meeting_recordings/kncn_group5_20200110.dvc
uv run --locked --group data python scripts/fetch_meeting_recording.py --verify
```

This is a real recording candidate for full-meeting testing. It has not yet been fully
human-transcribed or annotated with task/owner/deadline ground truth. Automatic captions
must be reviewed before being used as an ASR reference. This source does not yet support
claims about WER or task-extraction accuracy.

The full-file ASR run completed and exported 209 non-empty segments. It also exposed short,
fragmented recognition output that needs separate VAD/ASR review. The
[verification note](../../packages/audio/docs/FULL_MEETING_TEST.md) records the processing
and quality limits separately; the generated transcript is not a reference label.

See the [audio runbook](../../packages/audio/docs/RUNBOOK.md) for acquisition and execution commands.
