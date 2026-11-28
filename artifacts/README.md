# Model bundles

Weights, tokenizer/vocabulary, preprocessing and label definitions belong in compatible model bundles.
Payloads are ignored by Git and can be versioned with root-level DVC.
See [shared data management](../docs/data/DATA_MANAGEMENT.md).

The `router_project_call_evidence_20261129` bundle adds separate call and effort heads
and evidence for spoken commitments and agreed changes. Its DVC pointer identifies a
local-only artifact. To use the provisioned bundle for observation, set `LIVE_ROUTER_MODE=observe`
and point `LIVE_ROUTER_BUNDLE` at its directory.
