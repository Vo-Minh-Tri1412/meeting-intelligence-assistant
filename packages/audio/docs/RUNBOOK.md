# Audio MVP: WAV → VAD/ASR → transcript → Gemini

The installed `meeting_audio` package owns VAD, STFT, ASR adapters, scheduling and
the shared-transcript adapter. Runtime code does not import repository-root prototypes.

## Install and acquire artifacts

From the repository root:

```powershell
uv sync --locked --all-packages --extra asr --group data
uv run --no-sync python scripts/fetch_audio_artifacts.py
uv run --no-sync python scripts/fetch_audio_artifacts.py --verify
```

`configs/audio_artifacts.toml` pins model repository commits and every file's SHA-256.
S01 is the 30M streaming Chunk32 FP16 model; S02 is the 150M offline INT8 model.
The download includes one upstream Vietnamese WAV for a smoke check. Models live under
`artifacts/asr`; the WAV lives under `data/raw/asr`. Receipts and DVC pointers preserve
provenance, and every pointer sets `push: false`. Downloads never start training.

The optional `refinement` extra installs the PhoWhisper runtime. Its converted weights
are a separate artifact; the WAV MVP uses S01/S02 and does not require them.
Uploaded audio/video also needs FFmpeg and FFprobe. Put both executables on `PATH`,
or set `MEETING_AUDIO_FFMPEG_DIR` in `.env` to their containing directory for a local runtime.
`MIA_ASR_MODELS_DIR` overrides the model root; `MIA_PROJECT_ROOT` locates repository data
when launching from another directory. Model loading is explicit and local-only.

## Run the complete local flow

Configure the existing ignored `.env` with `GEMINI_API_KEY` to enable the optional LLM step.

```powershell
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

Run the CLI analysis tool directly on a WAV file (the included smoke WAV is `data/raw/asr/sherpa_demo/test_wavs/0.wav`):

```powershell
uv run --no-sync meeting-audio-demo data/raw/asr/sherpa_demo/test_wavs/0.wav --invoke-llm --profile fast --output runtime/audio_demo/result-v1.json
```

Omit `--invoke-llm` for ASR only. `--env-file` may point to another local configuration
file. `--meeting-started-at 2026-11-02T10:00:00+07:00` supplies a known wall-clock origin;
without it the agent is told that the meeting date is unknown. Output files are created
exclusively, preserving previous runs.

HTTP accepts the WAV bytes directly:

```powershell
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8001/api/meetings/demo/analyze-audio?invoke_llm=false' -ContentType 'audio/wav' -InFile 'data/raw/asr/sherpa_demo/test_wavs/0.wav'
```

Inputs: PCM 16-bit WAV, mono/stereo, 8–48 kHz. There is no fixed duration cutoff by default.
The configurable upload budget defaults to 2 GiB. `GET /api/audio-limits` supplies the UI
with the effective limits. Set `MEETING_AUDIO_MAX_UPLOAD_BYTES` or optionally
`MEETING_AUDIO_MAX_DURATION_SECONDS` in `.env`; blank/zero duration disables that cutoff.

Uploads roll from an 8 MiB memory spool into temporary files under `runtime/uploads`.
The files are removed when the request finishes, including on failure. CLI inputs stay
on disk. WAV data is read in blocks (default 10 seconds, configured by
`MEETING_AUDIO_READ_BLOCK_SECONDS`). Stereo mixing and 44.1/48 kHz resampling preserve
the source timeline; aligned filter halos avoid zero-padding artifacts at block joins.
One coordinator session spans the entire recording. Completed S02 waveforms are released,
while the ordered transcript and its source references remain available for final analysis.
Uploads use synchronous S02 so burst ingestion cannot saturate the live bounded queue.

`MEETING_AUDIO_MAX_ASR_SEGMENT_SECONDS` defaults to 20 seconds, including the two
80 ms padding regions. This is a model input limit. VAD keeps ordinary speech boundaries
and, when a span reaches the limit, prefers a low speech score near the end before forcing
a cut. S01 and S02 use the same cuts on the original sample timeline. Short gaps cannot
merge spans past the cap. A failure at S02 reports the affected source interval.

On the 8 GiB Windows development machine, two S02 sweeps on the same 90-second
continuous span measured about 598 MiB peak working set at 20 seconds, compared with
786–787 MiB at 30 seconds and 471–472 MiB at 10 seconds. The 20-second cap preserved
the original short recording's transcript and boundaries. These are local resource and
regression checks. Measuring recognition accuracy requires human reference transcripts.
One analysis runs at a time in each API process; concurrent requests receive HTTP 429.

The response contains validated `TranscriptSegment` records and an optional assistant
response. Segment IDs/order remain stable; the final S02 revision replaces the S01
preview. Speech timestamps use the source audio timeline. Unknown speakers stay null.
An ASR failure produces an error instead of sending provisional text to Gemini.
Provider failures preserve the completed transcript and set `assistant_status=failed`.
Gemini still enforces its explicit `GEMINI_MAX_HISTORY_CHARS` context budget. The application
does not silently truncate a long meeting to fit; provider/context errors preserve the ASR result.

## Full Vietnamese meeting fixture

The [recording catalog](../../../docs/data/MEETING_TEST_RECORDINGS.md) describes the selected
21-minute meeting, source video, automatic subtitles and derived WAV. Acquire/verify it with:

```powershell
uv sync --locked --all-packages --extra asr --group data --group media
uv run --no-sync python scripts/fetch_meeting_recording.py
uv run --no-sync python scripts/fetch_meeting_recording.py --verify
uv run --no-sync meeting-audio-demo data/processed/asr/meeting_recordings/kncn_group5_20200110/audio_16k_mono.wav --meeting-id kncn-group5-full --output runtime/audio_demo/kncn-group5-full.json
```

The downloader uses FFmpeg and Node.js 22+ on PATH. Source/derived receipts include hashes,
tool versions and the derivation link. The owner authorized private team Drive sharing for
this recording on 2026-11-06; its two DVC pointers now target `gdrive` with push enabled.
Source acquisition receipts remain unchanged and training stays disabled. Automatic
YouTube captions are reference material for review, not human ground truth or training labels.

The video, captions and WAV were pushed and restored successfully using a fresh cache.
Members with Drive folder access and local OAuth can pull the fixture directly:

```powershell
uv run --locked --group data dvc pull -r gdrive data/raw/asr/meeting_recordings/kncn_group5_20200110.dvc data/processed/asr/meeting_recordings/kncn_group5_20200110.dvc
uv run --locked --group data python scripts/fetch_meeting_recording.py --verify
```

## Scope

This is a WAV analysis flow. The existing WebRTC room-signaling endpoint forwards
signaling messages; it does not transport live microphone PCM to ASR.
LLM invocation/profile selection is explicit. The trained ML gate, live browser-audio
ingestion, diarization, validated task proposals and workspace application remain future work.
Gemini text is an assistant response, not an automatically applied task/calendar mutation.

## Verify

```powershell
uv run --no-sync pytest
uv run --no-sync ruff check .
uv run --no-sync python scripts/check_repository_layout.py
uv run --no-sync python scripts/check_git_data.py
```

Native S01/S02 tests require the `asr` extra and acquired models. PhoWhisper tests skip
when its runtime/weights are absent. The default CI environment runs unit/contract tests
without downloading weights or making model API calls.

Evaluation runners live under `evaluation/asr`. The current metric runner accepts explicit
manifest/prediction JSONL files, checks exact ID coverage and reports syllable-WER/CER
with a named normalizer. Reports under `evaluation/` describe
the original author's environment; their word-segmentation implementation and full
benchmark corpus were not supplied in PR #9. They are not a new evaluation of this checkout.
