# Development and Git workflow

## Environment

Python packages use the src layout and a uv workspace. Each package has its own manifest; the root lockfile fixes the common environment. Use `uv sync --locked` after pulling changes.

Node dependencies and their lockfile belong to `apps/web/`. Use `npm ci`, not a manually shared node_modules directory.

Configuration is read from environment variables and an optional root `.env`. Start from `.env.example`; configure both fast and deep LLM profiles before implementing real inference. The environment shell performs no provider calls.

Keep secrets, raw/private corpora, model weights, recordings, runtime databases and logs out of Git. Small reviewed fictional fixtures can be committed.

## Package independence

- Team 1: `uv run pytest packages/audio/tests` once audio tests exist.
- Team 2: `uv run pytest packages/intelligence/tests` once its tests exist.
- Team 3: `uv run pytest packages/workspace/tests` once business tests exist.
- Shared checks: `uv run pytest`, schema checks and frontend build.

Reserved test directories are currently empty except for foundation/contract checks. Do not interpret an empty team's test directory as completed functionality.

## Contracts

Run `uv run python scripts/export_contracts.py`, then `npm --prefix apps/web run contracts:generate`.

Use the check variants to detect stale generated files. Review breaking changes with both producers and consumers; include examples and update schema versions when appropriate.

## Git

1. Fetch current main and create a focused branch.
2. Keep changes limited to the task and the owning package.
3. Stage specific paths and inspect the staged diff.
4. Commit architecture/docs, environment, contracts and frontend setup separately.
5. Run relevant checks, push the branch and open a PR.
6. Review and merge through the team's agreed process.

Do not force-push main or publish local learning materials as part of application setup.
