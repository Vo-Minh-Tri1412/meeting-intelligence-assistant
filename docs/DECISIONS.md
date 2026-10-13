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

## Confirmed design decisions

The project owner approved the following on 2026-10-13:

- Team 2 will build the ML component. It produces separate call-eligibility and deep-processing predictions. These may share a representation; the numerical implementation belongs to Team 2.
- Use the fast or deep LLM profile according to effort selection. Allow one escalation from a fast result that fails checks. Missing information requires retrieval or clarification.
- Live context contains current workspace/draft state, transcript changes since the last successful checkpoint, recent dialogue and older evidence retrieved when necessary.
- Advance a checkpoint only through the input consumed by a successful accepted processing cycle. New arrivals remain pending. Revisions to consumed sources require validation/reprocessing.
- Accept transcript contract v0.1, including IDs, sequence, revisions, audio-relative milliseconds, nullable speaker labels and the final-segment flag.
- Stable segment IDs and increasing revisions handle corrections. Ignore duplicates and older revisions. Show partial text in the UI; create proposals from finalized segments. Finalized-segment splitting, merging and retraction are outside v0.1.
- Show proposals live. Users may approve during the meeting or at its end. Team 3 validates changes, records history and supports undo.
- The deep/high-effort profile performs the final reconciliation. Use the finalized transcript when it fits; otherwise perform source-linked partial reviews. Its result does not directly overwrite committed data.
- Routing thresholds, context limits, timeouts, tool-round limits and budgets are configurable and tuned through evaluation.
- GPU support is required. Its deployment and module allocation still need clarification.

## Configuration choices

Provider names, model IDs, provider-specific effort mappings and numerical limits are runtime configuration choices. They are not unconfirmed architectural principles.

## Remaining decisions requiring clarification

- Decision 5: persistence ownership/details and the recommendation to use SQLite for the MVP.
- Decision 8: the Team 2-to-Team 3 output contract and how model function calls map to canonical proposals.
- Decision 10: retrieval interfaces and the choice of historical-document indexing.
- Decision 14: GPU deployment, affected packages and accelerator-environment isolation.

ASR transport details are delegated to Teams 1 and 3 while preserving the accepted transcript boundary.
The data/training/evaluation strategy is not being specified in this confirmation pass.

## Status terminology

- **Confirmed:** the design is approved.
- **Configurable:** the design is approved; an operator chooses its values.
- **Not implemented:** the functionality has not been built. Approval does not change this status.

No placeholder model profile should be reported as an implemented or evaluated model.
