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
`MIA_ASR_MODELS_DIR` overrides the model root; `MIA_PROJECT_ROOT` locates repository data
when launching from another directory. Model loading is explicit and local-only.

## Run the complete local flow

Configure the existing ignored `.env` with `GEMINI_API_KEY` to enable the optional LLM step.

```powershell
uv run --no-sync uvicorn meeting_api.main:app --host 127.0.0.1 --port 8001
```

Open `http://127.0.0.1:8001/audio-demo`, select a WAV and optionally enable Gemini.
The included smoke WAV is `data/raw/asr/sherpa_demo/test_wavs/0.wav`.

The `/audio-demo` UI is for integration testing only. It was added during PR
normalization to exercise WAV → ASR → Gemini; it is not the official product UI.

The same use case is available from the terminal:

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

Inputs: PCM 16-bit WAV, mono/stereo, 8–48 kHz, at most 120 seconds and 24 MiB.
Stereo is mixed to mono; 44.1/48 kHz is resampled before ASR. Uploads use synchronous
S02 processing so a fast file upload cannot saturate the live bounded queue.
One analysis runs at a time in each API process; concurrent requests receive HTTP 429.

The response contains validated `TranscriptSegment` records and an optional assistant
response. Segment IDs/order remain stable; the final S02 revision replaces the S01
preview. Speech timestamps use the source audio timeline. Unknown speakers stay null.
An ASR failure produces an error instead of sending provisional text to Gemini.
Provider failures preserve the completed transcript and set `assistant_status=failed`.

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
with a named normalizer. Historical reports under `legacy/` and `evaluation/` describe
the original author's environment; their word-segmentation implementation and full
benchmark corpus were not supplied in PR #9. They are not a new evaluation of this checkout.
