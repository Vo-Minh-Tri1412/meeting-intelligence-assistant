# E1 — Reproduction and measurement contract

Run: `20261106T103524Z`. Main repository: `C:\file\meeting-intelligence-assistant`.
The result decision and measured tables are in `EXECUTIVE_SUMMARY.md` after execution completes.
Raw artifacts: `artifacts/asr_benchmark/e1/20261106T103524Z/`.

## Scope and architecture

This benchmark invokes the existing external `ASR.backends.sherpa_streaming`,
`sherpa_offline`, and `pho_whisper` implementations. It adds benchmark scripts and
tests only. VAD multi-band algorithms, causal/non-causal behavior, ASR models and
inference implementations, diarization, public contracts, and production routing
are preserved. A full-clip `SpeechSegmentAudio` envelope is used for the offline
adapters. This is ASR evaluation, not an end-to-end VAD/diarization benchmark.

S01 uses its native stateful chunk32 streaming session, 10,240-sample (640 ms)
input blocks at 16 kHz, with the existing finalization/tail padding. Input is fed
without real-time pacing. S02 and PhoWhisper use offline full-clip inference.
S01 loads epoch-31/avg-11/chunk-32/left-128 FP16 ONNX weights, with float32 audio,
80-bin features, greedy search, blank penalty 0, and existing 0.82 s tail padding.
S02 loads epoch-11/avg-2 INT8 encoder/decoder/joiner, greedy search, blank penalty
0 and the existing 100 ms minimum-input guard. Its legacy variant identifier
`S02_OFF_INT8_T4` does not override the explicitly configured two threads here.
PhoWhisper uses S06B small CT2 INT8, Vietnamese, beam=1, previous-text conditioning
off, internal VAD off and timestamps off. Fully resolved options and inherited
faster-whisper defaults are recorded in `resolved_runtime_config.json`.
These operating modes are different; elapsed compute time does not establish
speech-onset latency, partial-transcript stability, or production streaming reliability.

## Dataset identity and tiers

`manifest.jsonl` records stable sample IDs, source SHA-256, reference SHA-256 and
provenance, D1 decision/warnings, tier, observed stratum, preprocessing, prepared
PCM and file SHA-256, and deterministic result UID. `exclusions.jsonl` records
excluded physical duplicates and other policy exclusions. Unselected eligible
samples are counted by stratum in `selection.json`; selection is not a claim
that every unselected eligible sample is defective.

Seed: **20261106**. Tier B selection is seeded round-robin across actual partition,
duration (<2 / 2–5 / >=5 s), source sample rate, D1 warning presence, and reference
token-count strata (<=5 / 6–15 / >15). Rare strata are oversampled. No population
weights are applied. D1 energy-shape near-candidate edges prevent selecting both
endpoints in the primary set; those edges are not certified duplicate speech.
`unique_reference_sensitivity.json` additionally keeps one deterministic UID per
normalized Tier B reference, without consulting predictions or errors. It does
not replace the primary manifest or prove speaker/session independence.

Tier A requires a current D2 MATCH with exact source/reference/context/selected
reference identity, plus D1 scoring eligibility. OTHER free text and UNCERTAIN
are not ground truth. A D2 MATCH does not override D1 quarantine. D2 records are
reviewer reports, not independently certified labels. Original SQLite is opened
read-only and backed up to `d2_snapshot.sqlite`; `d2_records.json` is the snapshot
used for reconciliation, not an old export assumed current.

Tier B contains eligible FPT canonical byte-unique samples with provisional
original TXT references and no D2 review identity. Tier C keeps reviewed/excluded
special cases separately, including pilot WAV transformations. Pilot categories
and source groups remain separate. No Tier C WER/CER is included in A/B tables.

Audio is decoded twice using soundfile float32, checked for equality and finite
values, converted to mono by channel mean, resampled with scipy `resample_poly`
to 16 kHz, and clamped to [-1,1] to meet the existing audio contract. Clipping
counts and source rate/channels are recorded. Every model receives the same
frozen `.npy` waveform; source files are never rewritten. A known unstable Tier C
decode may use one explicitly marked frozen realization, never accuracy scoring.
Nonzero PCM does not certify speech content or transcript correctness.

## Exact scoring

Strict view: Unicode NFC and collapsed whitespace, preserving case and punctuation.
Normalized view: NFC, casefold, replace every Unicode category-P punctuation
character with a space, then collapse whitespace. Accents and digits are kept;
there is no lexical correction, number expansion, Vietnamese word segmentation,
reference-guided prompt, or LLM transcript rewriting.

WER splits on whitespace: **Vietnamese syllable/token-oriented WER**, not linguistic
word WER. CER counts Unicode codepoints after removing spaces in the respective
view. Both use unit-cost Levenshtein S/D/I with deterministic traceback priority
substitution, deletion, insertion. Tied alignments may attribute edits differently
while total distance stays equal. Corpus rates sum edit counts and denominators,
not per-clip rates. Empty-reference rates are null, retaining insertion counts;
nonempty-reference/empty-output scores all deletions. Rates above 100% are valid.
Alignment is bounded at 4,000,000 DP cells; overflow is an explicit scoring failure.

Confidence intervals use 1,000 seeded clip-bootstrap draws. They condition on the
selected clips and reference validity; speakers/sessions are unknown, repeated
texts exist, and intervals are not population/generalization guarantees. A five
sample Tier A interval provides especially weak evidence.

## Runtime and resources

Models run sequentially on CPU, two inference threads each, no network/API calls.
The main environment cannot run all models; the existing external environment at
`C:\file\VAD_ASR_Diarization\ASR_Benchmark\.venv` supplies the installed runtimes.
No packages or model weights are installed/downloaded. Each readiness JSON stores
Python/package versions, model assets/hashes, executable, mode, and load timings.

The existing PhoWhisper-small CT2 INT8 folder lacks a tokenizer. An isolated local
view under this run copies those existing CT2 files and the tokenizer/preprocessor
from the already present PhoWhisper-small HF snapshot. The external backend's
normal loader loads that view with local-files-only and offline environment flags.
No replacement model or injected inference factory is used.

`inference_s` includes the existing adapter's feature extraction, decoding and
finalization, including S01 tail padding. Duration is the unpadded frozen audio
length / 16,000. RTF = inference_s / duration. `wall_s` adds prepared-file read/hash
and record handling but ends before SQLite commit; it excludes model loading.
Worker `elapsed_s` includes model load, all samples, checkpoint/export work.
`load_s` includes asset hashing/import/backend construction, not pure model load.
First inference in each process is included and flagged; no warm-up samples are
discarded. Smoke tests precede full runs and OS caches are not flushed, so this is
not a controlled machine-cold measurement.
PhoWhisper retains the installed faster-whisper defaults for options the existing
adapter does not override, including temperature fallback `[0,.2,.4,.6,.8,1]`,
best_of=5, compression/log-probability/no-speech thresholds. The resolved function
signature is saved in `resolved_runtime_config.json`. Beam size is explicitly 1;
that does not disable every fallback. The selection/bootstrap seed does not prove
bitwise deterministic inference if a sampling fallback is exercised.

RAM is process RSS sampled every 20 ms with Windows process-lifetime peak working
set where available. The reported peak is the worker process peak, not isolated
model-weight memory or a clip-specific incremental allocation. VRAM is unavailable
because no CUDA device was observed and GPU inference was not used; null is not
an invented zero measurement. Other desktop processes, caching and CPU contention
are uncontrolled. Do not extrapolate these CPU timings to GPU or other machines.

## Execution (PowerShell)

From the main repository, use the existing external environment for inference:

```powershell
$env:VIRTUAL_ENV = 'C:\file\VAD_ASR_Diarization\ASR_Benchmark\.venv'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$e1Config = 'artifacts/asr_benchmark/e1/20261106T103524Z/config.json'
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model S01 --smoke --limit 3
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model S02 --smoke --limit 3
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model PhoWhisper --smoke --limit 3
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model S01
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model S02
py -X utf8 -m scripts.e1_benchmark.run --config $e1Config --model PhoWhisper
```

The per-model SQLite commits after every prediction, with primary-key UID and a
signature over config, assets, manifest, worker and metric code. Re-execution
skips existing records, including explicit failures; it does not silently retry
them. Changed signatures are refused. Use a new versioned output for changed
inputs/config/code. A normal resume overwrites that model's readiness/export file;
preserve original completion readiness before a resume timing experiment.
The summarizer prefers `<model>_first_completion_readiness.json` when explicitly
preserved, so a no-new-predictions resume does not replace full-run timing figures.
This verifies checkpoint/resume, not crash injection or database-corruption recovery.
The signature covers worker/metric code, not every transitive external adapter or
runtime binary. Compare recorded package versions/external source hashes before
resuming; a changed external environment requires a new versioned run. No such
package/model/source changes were made during this execution.

Preparation is separate and refuses to overwrite a manifest. For a new selection,
create a new output/config and a fresh read-only D2 backup/export first, then run:

```powershell
uv run --locked --no-sync py -m scripts.e1_benchmark.prepare --config '<new-config-path>'
uv run --locked --no-sync py -m scripts.e1_benchmark.summarize --config '<completed-config-path>'
uv run --locked --no-sync py -m scripts.e1_benchmark.verify --config '<completed-config-path>'
uv run --locked --no-sync py -m scripts.e1_benchmark.report --config artifacts/asr_benchmark/e1/20261106T103524Z/config.json
```

Configuration contains absolute local paths and does not silently locate or
download missing assets. Original D1/D2 artifacts are not migrated or modified.
`prepare`, `run` and `summarize` support new versioned configurations. The narrative
renderer `report` is deliberately specific to this audited run and manifest hash:
its descriptive counts/observations must be reviewed for a new selection, and it
refuses another run to protect these phase reports from stale prose/overwriting.
See `TEST_MATRIX.md` for actual verification commands and categories.

## Interpretation and rights

FPT is useful for diagnostic WER/CER. S01/S02 declare corpus-level FPT training
exposure; individual local file membership is unknown. PhoWhisper training exposure
may differ and is not proven absent. These results cannot select a definitive
training-independent generalization winner. They also do not measure meeting
endurance, diarization DER, VAD accuracy, or production readiness.

Dataset/model rights remain **LICENSE_REVIEW_REQUIRED**, separate from technical
readiness. Existing Pho backend metadata says MIT whereas the earlier D1 provenance
audit records BSD-3-Clause for the upstream PhoWhisper card: this metadata discrepancy
is disclosed, not silently resolved or treated as a license clearance.

Related documents consulted: `packages/audio/docs/CP1_IMPLEMENTATION_REPORT.md`,
`INTEGRATION_PHASE2_IMPLEMENTATION_REPORT.md`, `INTEGRATION_PHASE3_RELEASE_GATE.md`,
and `INTEGRATION_PHASE4_RELEASE_GATE.md` in that same directory;
D1 `READINESS_DECISIONS.md` and `PROVENANCE_LICENSE_CONTAMINATION.md`; D2
`IMPLEMENTATION_REPORT.md`/`RELEASE_GATE.md`; D2 bugfix `REPORT.md`; external
`ASR_Benchmark/Research/BENCHMARK_PROTOCOL.md` and relevant `MODEL_REGISTRY.md`
entries. The corresponding adapters, contracts, D1/D2 catalog and tests were
checked against those decisions before implementation.
