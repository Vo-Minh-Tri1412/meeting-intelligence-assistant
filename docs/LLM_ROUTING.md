# LLM routing and tools

## Confirmed model requirement

Use at least two distinct LLM models with different effort profiles:
- **Fast / low effort:** normal incremental processing.
- **Deep / high effort:** selected difficult cases, escalation and final reconciliation.

Actual providers and model IDs have not been selected. Internal effort labels must be mapped to settings supported by each selected provider. Two different effort settings on one model alone do not satisfy the agreed two-model requirement.

## Call eligibility and effort are different predictions

A call score estimates whether this content needs assistant processing. It is not automatically a reasoning-complexity score.

“Schedule the project meeting on Friday at 15:00” may clearly require processing but be easy. “Move that deadline according to the revised meeting, except Lan's part” may require resolving distant references and conflicting state.

Two candidate ML designs remain open:
1. One classifier with skip / fast / deep labels.
2. Separate call-eligibility and effort predictions, potentially sharing a model representation.

The folder structure supports both. It does not prescribe a trained model, a threshold or a neural architecture.

## Learning the effort selector

Prefer a task-dependent target: the least expensive profile that meets the required quality target.

Run representative transcript prefixes and state snapshots through both configured profiles. Compare outputs with reviewed reference proposals and record semantic correctness, validation outcomes, cost and latency. Both profiles can fail.

A learned selector should be evaluated on held-out meetings. A subjective human “complexity” score alone may not predict whether the deep model improves the output. See [RouteLLM](https://arxiv.org/abs/2406.18665) for research on learned routing between stronger and weaker models.

Proposed escalation reasons include unresolved cross-turn contradictions or a fast result failing semantic checks. Missing data may require retrieval or clarification. Authentication errors and rate limits are operational failures, not proof of high reasoning complexity.

## Prompt and RAG ownership

Team 2 owns role instructions, extraction prompts, retrieved context and source-grounded interpretation. Team 3 exposes current projects, members, tasks and schedules through query interfaces.

For structured current data, start with direct filtered queries. Add semantic retrieval for historical text/documents when needed. RAG context and training datasets have different purposes.

## Function calling

A function definition describes an allowed name, purpose and argument schema. The LLM returns a structured request; application code validates the request, executes the corresponding handler and can return the result to the model.

Function calling is different from the ML gate calling the LLM API. See [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling).

Reserved locations:
- `tools/definitions/`: allowed tool schemas.
- `tools/handlers/`: delegation to approved application capabilities.
- `application/`: bounded model/tool loop and processing policy.
- `adapters/llm/providers/`: provider-specific message mapping.

Normal model-driven tools should read context or create proposals. Applying changes to committed records belongs to Team 3's validated command flow.

Define limits for tool rounds, retries, timeouts and duplicate call IDs before implementing execution. Output shape validation does not guarantee factual correctness.
