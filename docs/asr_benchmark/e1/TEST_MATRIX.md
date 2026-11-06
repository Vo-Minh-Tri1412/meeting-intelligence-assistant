# E1 — Test matrix and evidence boundaries

Full relevant regression invocation: **134 passed, 0 failed, 0 skipped**, 128.03 s.
After the summary gate tests were expanded, the 19 E1 metric/fixture cases were
run again: **19 passed** in the final focused follow-up. These counts
describe tests, not recognition accuracy.

| Category | Evidence | Count | What it verifies |
|---|---|---:|---|
| Synthetic metric | `test_e1_benchmark.py` edit/view/aggregate cases | 9 | S/D/I; perfect, empty reference/output, diacritics/NFC/case/punctuation/whitespace, long-output bound, corpus aggregation |
| Fixture integration | remaining E1 cases | 10 | D1 exclusion, D2 identity and non-GT verdicts, metadata strata, checkpoint/idempotency and changed-manifest refusal, separated tiers/missing-model gate, outcome-blind sensitivity |
| Real-data preparation | `test_e1_real_preparation.py`, E1_RUN supplied | 3 | actual selected identities/tier policy, all frozen waveforms/file hashes/dtype/finite/range, current 38-record snapshot and accepted reference hashes |
| Existing regressions | D1 12; D2 17; playback 7; environment 3; contracts 10; Phase 3 integration 41; Phase 4 reliability 15; Phase 4 evaluation 7 | 112 | existing behavior and integration contracts, including real external coordinator where required |
| Genuine model smoke | existing default S01/S02/PhoWhisper backends | 3/model | actual local model loading and transcription, not injected predictions |
| Genuine full inference | per-model SQLite/checkpoint/export | 1,041/model | full selected inputs, success/failure accounting, raw model output and measured compute/resources |
| Real-backend resume | restart each real model worker | 1,041 reused/model; 0 new/model | identical prediction SHA-256 before/after, unchanged signature, 1,041 unique UIDs/model |
| Zero-signal evidence | frozen actual inference inputs | 5 | finite float32, exactly zero nonzero samples, matching prepared PCM SHA-256; raw outputs separately retained |
| Read-only source protection | `scripts.e1_benchmark.verify` | 214 baseline files; 1,042 source files | existing files, selected original audio plus TXT, D2 reviews, assets, tracked Git status |
| Static | Ruff on E1 scripts/tests; Git diff whitespace | separate commands | syntax/style and tracked-diff whitespace; not model quality |

Fixture tests deliberately inject a fixture backend in pytest temporary directories.
Genuine smoke/full workers do not use this injected backend. Phase 3/4 integration
regressions also do not constitute new real-model accuracy or meeting-endurance tests.
The nine smoke predictions reuse samples from the full run; they are not additional
independent corpus samples. See the per-model readiness files for actual completion.

## Commands actually used

PowerShell, main repository working directory:

```powershell
$env:E1_RUN = 'C:\file\meeting-intelligence-assistant\artifacts\asr_benchmark\e1\20261106T103524Z'
$env:MIA_VAD_ASR_SOURCE_ROOT = 'C:\file\VAD_ASR_Diarization'
uv run --locked --no-sync py -m pytest tests/integration/test_e1_benchmark.py tests/integration/test_e1_real_preparation.py tests/integration/test_d2_playback_bugfix.py tests/integration/test_d2_dataset_review.py tests/integration/test_d1_dataset_audit.py tests/integration/test_environment.py tests/integration/test_phase3_application_audio.py tests/integration/test_phase4_reliability.py tests/integration/test_phase4_evaluation.py packages/contracts/tests -q -o addopts='' --junitxml=docs/asr_benchmark/e1/TEST_RESULTS.xml
uv run --locked --no-sync py -m pytest tests/integration/test_e1_benchmark.py -q -o addopts='' --junitxml=docs/asr_benchmark/e1/TEST_RESULTS_SUMMARY_FOLLOWUP.xml
uv run --locked --no-sync ruff check scripts/e1_benchmark tests/integration/test_e1_benchmark.py tests/integration/test_e1_real_preparation.py
uv run --locked --no-sync py -X utf8 -m scripts.e1_benchmark.verify --config artifacts/asr_benchmark/e1/20261106T103524Z/config.json
git diff --check
```

Inference and preparation/aggregation instructions are in README.md. Full inference
uses the external existing model environment, not a pytest fixture.

Raw logs are under `artifacts/asr_benchmark/e1/20261106T103524Z/`:

- `tests_final.stdout.log` / `.stderr.log`, JUnit in this documentation directory.
- `tests_summary_followup.stdout.log` / `.stderr.log` and follow-up JUnit.
- `ruff.stdout.log`, `protection.stdout.log` / `.stderr.log`.
- `prepare.*.log`, `smoke_<model>.*.log`, `<model>.*.log`, corresponding readiness JSON.

## Earlier attempts retained honestly

- First focused set: 20 passed, before adding the summary/sensitivity fixture checks.
- Next focused/existing set: 70 passed, before the sensitivity fixture was added.
- Expanded run without MIA_VAD_ASR_SOURCE_ROOT: 79 passed, 55 skipped; preserved as
  `tests_without_external_root.*`. This was followed by the 134-pass run with that variable.
- Initial Ruff found E731 on a newly added sensitivity lambda; replaced by a named
  function. `ruff_initial.stdout.log` preserves that finding; final Ruff passes.
- First summary-gate follow-up: 18 passed, 1 failed because the test read UTF-8 JSON
  with the Windows default encoding. The test now specifies UTF-8; subsequent 19
  pass. The prior log is `tests_summary_before_utf8_fix.stdout.log`. Production
  inference and stored predictions were unaffected.

No recovery from a killed process, database corruption, hardware fault or power
loss is claimed. Fixture resume verifies skip/idempotency and signature refusal;
any real resume experiment is recorded separately in `resume_verification.json`.
In this execution all three real-backend resume checks passed. Full-run readiness
was preserved as `<model>_first_completion_readiness.json`; resume readiness and
logs use `<model>_resume_*`. Resume does not add new independent inference samples.
`zero_signal_input_verification.json` and `zero_signal_examples.json` preserve
the verified inputs and the observed S01 0/5, S02 5/5, PhoWhisper 5/5 nonempty outputs.
