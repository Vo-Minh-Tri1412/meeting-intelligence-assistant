# Development and Git workflow

## Environments

Default Python environment: uv sync --locked. Web: npm --prefix apps/frontend ci.
Data tools: uv sync --locked --group data; invoke DVC with uv run --locked --group data dvc.
PyTorch is an optional ml extra in a separate environment; see
[ML setup](../../packages/intelligence/docs/ml/README.md).
Keep the API/UI/storage environment independent of accelerator imports.

Start application configuration from .env.example. Configure distinct fast/deep model profiles
when implementing inference; model IDs and numerical settings are runtime choices.

## Shared boundaries and documentation

Transcript Python definitions generate JSON Schema and frontend types.
Run scripts/export_contracts.py and the web contracts:generate command after changes.
Proposal v0.1 is an accepted design; its executable model is a future feature task.

Shared documentation lives under docs/architecture, contracts, decisions, development and data.
Module-specific documentation lives in the owning package's docs directory.
Use links to one authoritative definition instead of duplicating shared contracts.

## Data

Follow [DVC](../data/DATA_MANAGEMENT.md). Real corpora, annotations, checkpoints, recordings,
application databases and credentials stay outside Git. Fictional reviewed fixtures can be committed.
The LaTeX report source is committed; its local preview/build products are ignored.

## Git

1. Fetch main and use a focused branch.
2. Stage specific paths and inspect the staged diff.
3. Run the data policy check and relevant foundation/build checks.
4. Keep docs/decisions, environment/data tooling and report-template changes in separate commits.
5. Push the branch and open/update a PR for review.
6. Record actual individual contributions and evaluation evidence before submission.

Do not force-push main or publish the local learning book/course-reference folder.
Reserved feature/test folders do not imply completed functionality.
