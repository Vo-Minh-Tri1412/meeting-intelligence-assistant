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

Model architecture, text representation, dataset and training/evaluation parameters will be
recorded when experiments are selected. They are not claimed as implemented or measured now.
Version complete bundles (weights, tokenizer/vocabulary, preprocessing and label definitions)
with root-level DVC; do not commit model payloads into Git.
