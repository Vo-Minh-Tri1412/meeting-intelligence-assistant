# Quân's Multi-Band Adaptive VAD Engine

Isolated snapshot of the VAD engine for development in the `meeting-intelligence-assistant` Codespace.

This snapshot is **not wired into** or replacing `packages/audio/src/meeting_audio`. It does not change the shared streaming pipeline.

## Contents

- `Dictionary/STFT.py`: shared custom STFT and streaming STFT.
- `VAD/`: Multi-Band Adaptive VAD layers, streaming/offline wrappers, router, contracts, and Phase 6A ingest adapter.
- `tests/`: focused tests that do not require the report-side WAV corpus.

Source snapshot: `minhquannp2211-design/VAD_ASR_Diarization`, branch `feat/vad-ingest-adapter`, commit `1c32dd08ac50be96d321c9200bcaf7142d197967`.

## Run focused tests

From this directory:

```bash
python -m pip install -r requirements.txt
python -m pytest tests/test_stft.py tests/test_noise_estimator.py tests/test_pipeline_contracts.py tests/test_vad_ingest_adapter.py -q
```

These focused tests are not an end-to-end accuracy benchmark. Report-dependent parity tests and the pilot WAV corpus are not copied into this snapshot.

## Integration boundary

`VADIngestAdapter` expects each PCM sample to be fed once in chronological order with an absolute `first_sample_index`. Do not feed overlapping inference windows repeatedly into its stateful VAD session. Wiring this adapter into `StreamingPipeline` is a separate integration task and is not part of this commit.
