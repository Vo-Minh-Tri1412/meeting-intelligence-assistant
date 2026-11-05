# Full-meeting file verification — 2026-11-05

The registered KNCN group-5 recording was downloaded as a 720p MP4 with Vietnamese
automatic captions, then converted to 16 kHz mono PCM WAV. Both versions have
DVC pointers and SHA-256/source/derivation receipts; see the
[recording catalog](../../../docs/data/MEETING_TEST_RECORDINGS.md).

The new file reader processed the entire 1279.745-second WAV in one S01/S02 coordinator
session and returned 209 non-empty finalized transcript segments. IDs were unique,
sequence/start timestamps increased, and the final exported speech interval ended at
1274.215 seconds. The complete result is retained locally under
`runtime/audio_demo/kncn-group5-full-asr.json`.

All 209 segment references were retained in the analysis prompt. Its compact JSON plus
system instructions occupied 26,269 characters, below the configured 60,000-character
budget. This check used a capture stub, without making a Gemini request.

The 181-second regression fixture verifies one session, contiguous sample indices,
bounded reader blocks and absolute timestamps beyond two minutes. 44.1/48 kHz tests
compare joined block output to one-pass resampling, including block boundaries. HTTP
tests exercise uploads larger than the former 24 MiB limit and temporary-file cleanup.

The full Python suite passed: **264 passed, 7 skipped**. Optional Torch, PhoWhisper/
three-track weights and the unacquired Chunk16 model account for the skips.

## Recognition quality remains a separate concern

Successful whole-file processing is not an accuracy result. The exported transcript is
short (2,467 characters) and fragmented. A first-30-second S02 probe without VAD produced
longer connected text, pointing to segmentation/recognition behavior requiring review.
The first 30 seconds were also compared against the existing main-branch WAV pipeline:
the new reader produced identical transcript records, including timestamps and revisions.
This input-handling change does not resolve that existing recognition-quality issue.

No human transcript or task/owner/deadline reference has been prepared. The YouTube captions
are automatic and contain visible recognition errors; neither WER nor extraction accuracy
is claimed. Raw audio, video, captions and runtime results remain outside Git. No training
or automatic workspace changes were run.

## Drive transfer completed — 2026-11-06

The owner subsequently authorized private Google Drive transfer. Both pointers now enable
push to the configured `gdrive` remote. All seven referenced cache objects were uploaded;
a disposable repository with an empty workspace and fresh cache fetched them and restored
the video, captions, WAV and both receipts with matching hashes. This completes the fixture
backup/restore work; recognition-quality limitations described above remain separate.
