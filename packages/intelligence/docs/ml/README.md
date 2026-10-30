# ML framework and environment

The selected framework is **PyTorch**. Team 2 owns a trained call-eligibility prediction and a
separate deep-processing prediction; shared representation is allowed. PyTorch autograd does not
replace the team's responsibility to explain representation, architecture, loss, training and routing.

The package exposes an optional ml extra. Default API/environment installs do not install Torch.
Windows/Linux use CUDA 12.8 wheels from the explicit PyTorch index in the root manifest.
The current development laptop has an RTX 3050 Laptop GPU with 4 GB VRAM; this is an observed
machine property, not a requirement for every collaborator.

For an isolated environment, run from the repository root in PowerShell:

    $env:UV_PROJECT_ENVIRONMENT = ".venv-ml"
    uv sync --locked --package meeting-intelligence --extra ml
    uv run --locked --package meeting-intelligence --extra ml python -c "import torch; print(torch.__version__); print(torch.cuda.is_available())"
    Remove-Item Env:UV_PROJECT_ENVIRONMENT

Select another wheel backend through a reviewed manifest/lock update if deployment hardware
requires it. GPU-heavy inference is isolated in a worker process behind the agreed interfaces.

## Implemented baseline (not trained)

`configs/router_baseline.toml` configures a character TF-IDF encoder and PyTorch MLP with
a shared hidden layer and separate call/effort heads. Current utterance and dialogue/draft
context occupy separate feature blocks, with context-presence flags. Character features
preserve Vietnamese accents. Vocabulary/IDF are fitted on training rows only; source labels,
dataset IDs and reviewer information never enter features.

Both targets use binary cross entropy on logits. Effort loss is averaged over eligible rows
with known labels; unknown effort is masked, never turned into a negative. The trainer uses
AdamW, dropout, clipping, early stopping and configurable fixed thresholds. Model selection
uses validation loss; test evaluation happens once after selection. Scores are not claimed
to be calibrated, and these initial hyperparameters are not measured optima.

This baseline can lose distant references. Richer encoders should follow validation evidence.
See the [dataset registry](../../../../docs/data/INTELLIGENCE_DATASETS.md).

## Router label policy v1

- Features contain finalized text, recent dialogue and relevant draft state available at
  decision time. Do not include future turns or reference answers.
- `call_llm=1`: interpretation/clarification/proposal processing is needed now; `0`: retain
  content without a call now. Original intent names are not router gold labels.
- `needs_deep` is 0/1 only for `call_llm=1` when effort is known; otherwise null. API errors
  are not positive effort labels.
- Reviewed rows need `reviewed=true`, `reviewer`, `label_reason` and `label_policy=router-v1`.
- Keep original source splits and group fluent/disfluent/paraphrase variants together.
  Preparation rejects identical normalized inputs across different splits too.
- Initial effort labels can use a documented human rubric; later validate it against paired
  model runs and reviewed expected outputs. Record model/prompt versions because the meaning
  of effort depends on the selected pair.

All exported candidates currently have unknown router labels. Training refuses them until
the team supplies reviewed examples. There is no silent auto-labeling step.

The [Context Annotation Studio](../../../../apps/labeler/README.md) supports manual labels
and explicit AI suggestions at selected text positions. `non / fast / deep` map to the two
targets. AI proposals remain unreviewed; human edits/confirmations change their current
origin to Human and preserve the full audit history. The owner's private local-use policy
for meeting-to-task is separate from immutable publisher metadata and is hashed in prepared
manifests. No studio action runs training.

## Commands

The default environment remains independent of Torch. Use the isolated ML environment:

```powershell
$env:UV_PROJECT_ENVIRONMENT = ".venv-ml"
uv sync --locked --all-packages --extra ml

# Default is preflight only; no fitting, optimizer updates or artifact creation.
uv run --locked --all-packages --extra ml python -m meeting_intelligence.ml.train --config configs/router_baseline.toml

# Fictional forward/loss/serialization tests; no optimizer steps.
uv run --locked --all-packages --extra ml pytest packages/intelligence/tests --tb=short
Remove-Item Env:UV_PROJECT_ENVIRONMENT
```

Preflight reports missing reviewed/prepared data until it exists. A future explicitly
authorized training invocation must append `--execute`; setup has not invoked that flag.
Existing output directories are refused to preserve previous runs.

The future bundle contains weights, fitted features, complete config, dimensions, data/config
hashes, package versions, epoch history and validation/test metrics. Register the complete
bundle in `artifacts/intelligence/` with DVC after that run and preserve source restrictions.
`features.joblib` is Python serialization: load only bundles produced by trusted code.
