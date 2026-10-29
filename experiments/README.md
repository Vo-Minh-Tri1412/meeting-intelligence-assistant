# Experiments

This area follows the [architecture](../docs/architecture/SYSTEM.md) and [development workflow](../docs/development/WORKFLOW.md).

Module 2's baseline trainer is `meeting_intelligence.ml.train`, configured by
`configs/router_baseline.toml`. See the [ML commands and label policy](../packages/intelligence/docs/ml/README.md).
The default command performs preflight only; training requires `--execute`. No training has
been performed during setup. Data/model payloads stay in DVC-managed, Git-ignored paths.
