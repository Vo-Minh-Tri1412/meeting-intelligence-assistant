# Decisions and open questions

Updated: 2026-10-13. This file separates explicit decisions from architecture recommendations.

## Confirmed

1. The input is live audio.
2. There are three teams, each with two people.
3. Team 1 produces transcript content with time and speaker information.
4. Team 2 owns the ML decision to call an LLM and the LLM processing itself.
5. Team 3 consumes the resulting data to update and display schedules and other application information.
6. Team members can choose APIs, existing models or their own implementations behind agreed interfaces.
7. At least two distinct LLM models are required, with different effort profiles. The foundation names them **fast/low** and **deep/high**.
8. The project needs a layered folder structure, a configurable development environment and English documentation.
9. Work is published through a dedicated Git branch and separate commits for distinct changes.
10. At this stage, executable files are limited to environment setup, health checks, contract definitions and contract-generation tooling.

## Baseline and design recommendations

- Keep call eligibility separate from effort selection. A binary call gate remains supported.
- Prepare room for a learned effort selector or a multi-output router.
- Use one API to compose three independently testable packages initially.
- Keep transcript history, conversation drafts and committed workspace data separate.
- Use incremental context plus relevant history for live processing.
- Treat the deep final review as reconciliation that produces proposals, not a direct database write.
- Use a shared contract source and generate cross-language representations.

## Not yet decided

- Exact providers, model IDs and provider-specific effort settings.
- Whether the ML implementation uses two prediction heads, a separate selector, or one three-class router.
- Routing thresholds, training datasets, quality targets, latency and cost budgets.
- Exact ASR wire format and acknowledgement/reconnect behavior.
- Final acceptance of the extra metadata fields in transcript contract v0.1.
- Complete proposal operation schemas and entity-resolution rules.
- Approval timing: during the meeting, at the end, or both.
- RAG storage/indexing choices and final-review context limits.
- Whether a GPU-heavy package needs a separate runtime environment or service.

No placeholder model profile should be reported as an implemented or evaluated model.
