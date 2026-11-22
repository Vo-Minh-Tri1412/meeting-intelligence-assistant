# Reproduce the technical checks

From the isolated integration checkout, using the existing Node dependencies for both apps:

```powershell
Set-Location C:\file\mia-phase3-1-integration
$env:VIRTUAL_ENV='C:\file\meeting-intelligence-assistant\.venv'
$env:PYTHONPATH=(Get-Location).Path + ';' + ((@('packages/contracts/src','packages/audio/src','packages/intelligence/src','packages/workspace/src','apps/api/src') | ForEach-Object { Join-Path (Get-Location) $_ }) -join ';')
$env:MULTITRACK_RUNTIME_VENV=$env:VIRTUAL_ENV
$env:MIA_ASR_MODELS_DIR='C:\file\VAD_ASR_Diarization\ASR_Benchmark\Models'
node --test apps/backend/tests/*.test.mjs apps/frontend/tests/*.test.mjs
py -m pytest experiments/participant_tracks_phase3_1/test_bounded.py experiments/participant_tracks_phase3_1/test_zip_audit.py experiments/participant_tracks_phase3/test_exports.py packages/audio/tests/test_wav_transcription.py packages/contracts/tests/test_transcript.py tests/integration/test_live_audio_transport.py -q
node experiments/participant_tracks_phase3_1/browser_smoke.mjs
py -X utf8 experiments/participant_tracks_phase3_1/native_long.py
py -X utf8 experiments/participant_tracks_phase3_1/audit_zip.py 'C:\path\to\downloaded.zip'
```

The Chrome harness uses loopback ports 19031 and 19032, a fresh temporary Chrome profile, and local fixture sessions and fake audio inputs. It exercises the application's room UI and Socket.IO pilot service. It does not connect to a live user database. The native long-crop script uses *only* a technical source from the locally preserved Phase 1 evidence.

For the six-socket native run, generate input descriptions in the ignored Phase 3.1 evidence directory with `py -X utf8 experiments/participant_tracks_phase3_1/technical_inputs.py` on a fresh evidence directory. Then run `node experiments/participant_tracks_phase3_1/run_native_smoke.mjs` with the environment above. Each run creates a separate private capture directory. Review the saved native summary and run the ZIP auditor on that run's `download.zip`. The diagnostic scripts rely on the local Phase 1 fixture directory. They do not download models or source audio.
