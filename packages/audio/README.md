# Audio processing

Team 1 owns the installed `meeting_audio` package: VAD, STFT, streaming S01 ASR,
offline S02 ASR and optional PhoWhisper refinement.

Start with the [current WAV MVP runbook](docs/RUNBOOK.md) for pinned DVC artifacts,
the HTTP/browser/CLI flow, supported formats, lifecycle and verification.

- `src/meeting_audio/asr/`: backends, internal contracts and coordinator.
- `src/meeting_audio/vad/`: VAD layers and padded waveform handoff.
- `src/meeting_audio/signal_processing/`: STFT primitives.
- `src/meeting_audio/application/wav_transcription.py`: bounded WAV ingestion and
  authoritative output through `meeting_contracts.TranscriptSegment`.
- `tests/`, `examples/`, `docs/`: module-owned tests, usage and documentation.

The [shared transcript contract](../../docs/contracts/TRANSCRIPT.md) remains authoritative.
Diarization is pending; unknown speaker labels stay null. Recordings, checkpoints,
model outputs and databases stay in the DVC/runtime namespaces, outside Git.
