# Intelligence documentation

Owner: Võ Minh Trí and Trần Hải Thiên, Team 2.
This module includes both the self-trained ML component and LLM processing.

Start with the [Gemini terminal agent](../README.md) for setup and manual prompt experiments.

- [ML framework and environment](ml/README.md)
- [LLM routing, retrieval and function calls](llm/ROUTING.md)
- [Context, cursors and reconciliation](context/STATE_AND_CONTEXT.md)
- [Evaluation documentation location](evaluation/README.md)

Shared [transcript](../../../docs/contracts/TRANSCRIPT.md),
[proposals](../../../docs/contracts/PROPOSALS.md), [decisions](../../../docs/decisions/PROJECT.md)
and [DVC](../../../docs/data/DATA_MANAGEMENT.md) remain outside this module.
Do not duplicate those contracts in local notes. The shared LaTeX [ML + LLM section](../../../docs/W2-Concept/sections/ml_llm.tex) contains six pages of CT and mathematical design. Its worked TF-IDF/MLP baseline explains representation, losses and gradients without changing the accepted two-output interface.
