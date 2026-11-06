# Evaluation

This area follows the [architecture](../docs/architecture/SYSTEM.md) and [development workflow](../docs/development/WORKFLOW.md).

The router trainer computes separate call and conditional-effort precision/recall/F1,
plus validation/test loss. Validation selects the checkpoint; held-out test data is evaluated
once after selection. No model metrics have been generated yet. Source/group/input leakage
and missing reviewed labels are rejected by the preparation/preflight stages.
