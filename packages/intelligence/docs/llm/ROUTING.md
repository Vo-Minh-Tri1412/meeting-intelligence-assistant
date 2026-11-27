# LLM routing and tools

## Confirmed model requirement

Use at least two distinct LLM models with different effort profiles:
- **Fast / low effort:** normal incremental processing.
- **Deep / high effort:** selected difficult cases, escalation and final reconciliation.

The standalone [Gemini starter](../../README.md) supplies configurable fast/deep defaults and
maps effort to Gemini thinking levels. Profile selection is manual; automatic ML routing,
escalation and final reconciliation remain unimplemented. Two different effort settings on
one model alone do not satisfy the agreed two-model requirement.

## Call eligibility and effort are different predictions

A call score estimates whether this content needs assistant processing. It is not automatically a reasoning-complexity score.

“Schedule the project meeting on Friday at 15:00” may clearly require processing but be easy. “Move that deadline according to the revised meeting, except Lan's part” may require resolving distant references and conflicting state.

Confirmed on 2026-10-13: separate call-eligibility and effort predictions, potentially sharing a model representation. Team 2 will implement the ML component using PyTorch. This decision does not fix a neural architecture or prescribe a dataset.

## Confirmed routing policy

Select the fast or deep profile using effort selection. A fast result that fails checks may escalate once to the deep profile.

Missing data may require retrieval or clarification. Authentication errors and rate limits are operational failures, not proof of high reasoning complexity.

Use the deep/high-effort profile for final reconciliation. Thresholds, context limits and operational budgets are configurable.

## Prompt and RAG ownership

Team 2 owns role instructions, extraction prompts, retrieved context and source-grounded interpretation. Team 3 exposes current projects, members, tasks and schedules through query interfaces.

Use direct filtered queries for structured current data. Historical text uses source-linked keyword/time/entity retrieval with a SQLite FTS5 adapter in the MVP. Semantic retrieval is an optional adapter upgrade driven by evaluation. RAG context and training datasets have different purposes.

Live proposal analysis selects pending final transcript revisions. It can send a small
preceding excerpt as separate context and uses only the current window as proposal
evidence. The worker checks the full serialized prompt against the shared character
limit before provider inference. Only a rejection before inference permits the caller
to split the window. Successful revision acknowledgements persist independently of
an already confirmed snapshot exchange. Transcript Lab and post-meeting analysis
use their own input paths.

## Function calling

A function definition describes an allowed name, purpose and argument schema. The LLM returns a structured request; application code validates the request, executes the corresponding handler and can return the result to the model.

Function calling is different from the ML gate calling the LLM API. See [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling).

Reserved locations:
- `tools/definitions/`: allowed tool schemas.
- `tools/handlers/`: delegation to approved application capabilities.
- `application/`: bounded model/tool loop and processing policy.
- `adapters/llm/providers/`: provider-specific message mapping.

Accepted integration: model-driven tools read context or create canonical proposals. Normalize provider name/arguments to the [output contract](../../../../docs/contracts/PROPOSALS.md). Team 3 validates and applies user-approved changes. No direct provider tool may bypass that flow.

Tool-round limits, retries and timeouts are configurable. Execution must handle duplicate call IDs. Output shape validation does not guarantee factual correctness.
