# Reproduce meaningful checks
Working directory: `C:/file/meeting-intelligence-assistant`. Run: `20261106T122751Z`.

Read data_gates.json before any model call. Existing traces are checkpoint files: the worker skips them; do not delete them to repeat inference for a report. E3 additional inference is prohibited by the missing-reference gate. E4 is one <=50s diagnostic only. New selections need a new output/baseline, not overwriting this run.

```powershell
$env:MVP_RUN = 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z'
uv run --locked --no-sync py -m pytest tests/integration/test_audio_mvp_validation.py -q -o addopts=''
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z' --stage E2
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z' --stage E4
$env:MIA_VAD_ASR_SOURCE_ROOT = 'C:/file/VAD_ASR_Diarization'
uv run --locked --no-sync py -m pytest packages/audio/tests/unit/test_ring_buffer.py packages/audio/tests/unit/test_sliding_window.py packages/audio/tests/unit/test_transcript_serializer.py packages/audio/tests/unit/test_vad_handoff_bridge.py packages/audio/tests/unit/test_reconciliation_fsm.py packages/contracts/tests -q -o addopts=''
uv run --locked --no-sync py -m pytest tests/integration/test_phase3_application_audio.py tests/integration/test_phase4_reliability.py tests/integration/test_phase4_evaluation.py -q -o addopts=''
uv run --locked --no-sync ruff check scripts/audio_mvp_validation tests/integration/test_audio_mvp_validation.py
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.verify --output 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z'
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.summarize --output 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z'
```

MIA's existing Python 3.12 environment is primary; only the existing external model environment's site-packages directory is appended inside this worker process. No global sys.path/environment installation. environment.json records actual package versions. Input waveforms are common frozen mono float32 16k; .05 gain and .7s prefixes are recorded derivatives, not production preprocessing. S01 chunk32 / S02 INT8, two threads/model, existing causal VAD thresholds/default speaker policy. Probe method overrides pass through to real existing methods and log original results; no acoustic model factories or fake predictions.

Source availability/provenance: source_availability.json; direct original source ASR/coordinator.py and MIA application classes. Related documents read: CP1_IMPLEMENTATION_REPORT.md; INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md; INTEGRATION_PHASE3_RELEASE_GATE.md; INTEGRATION_PHASE4_RELEASE_GATE.md; D1 READINESS_DECISIONS.md; D2 implementation and playback-bugfix reports; E1 EXECUTIVE_SUMMARY.md; external API_vad_asr_contract.txt; team ownership and shared v0.1 transcript contract. Existing state was inspected, not inferred from old PASS counts.

Optional future real-model replay, **not executed as additional work here**: create a new artifact directory, copy baseline.json/cases.jsonl/data_gates.json into it, keep the original absolute input paths read-only, and invoke the same E2/E4 commands with that new output path. No trace files are copied, so the cases really execute. Keep the original pinned baseline as replay provenance; do not render this run's fixed narrative over the audited reports. For example:

```powershell
$replay = 'artifacts/audio_mvp_validation/e2_e5/replay_USER_CHOSEN_UNIQUE_ID'
New-Item -ItemType Directory -Path $replay -ErrorAction Stop
Copy-Item -LiteralPath 'C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z/baseline.json','C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z/cases.jsonl','C:\file\meeting-intelligence-assistant\artifacts\audio_mvp_validation\e2_e5\20261106T122751Z/data_gates.json' -Destination $replay
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output $replay --stage E2
uv run --locked --no-sync py -X utf8 -m scripts.audio_mvp_validation.run --output $replay --stage E4
```

This reruns only the fixed bounded diagnostic selection, with E3 still blocked; it does not supply missing ground truth, a new meeting, or full 5SP wiring. Re-read the data gates first. Raw replay traces go only to the new directory. The narrative renderer rejects another output directory/run to protect this audited report set.

Artifact inventory: cases.jsonl, data_gates.json, original baseline hashes/review snapshot, all stage traces, speech_preservation.json, noise_review_reconciliation.json, source_availability.json, release_gate.json, resource_usage.json, protection.json and raw logs. Stage report generation does not rerun models. The report narrative describes this fixed 23+1-case selection and asserts the counts; review a new narrative for another selection.
