# Documentation map

Shared decisions and contracts live here. Implementation details live next to the owning module.
A design decision is not an implementation or evaluation result.

| Read | Source |
|---|---|
| Team members and ownership | [Team](TEAM.md) |
| Accepted project decisions | [Decision record](decisions/PROJECT.md) |
| Current executable features and LLM/tool counts | [Implementation status](architecture/IMPLEMENTATION_STATUS.md) |
| Current stack, stores and process ports | [Tech stack](architecture/TECH_STACK.md) |
| System boundaries and layers | [System](architecture/SYSTEM.md) |
| Shared state ownership | [State](architecture/STATE.md) |
| Audio-to-text boundary | [Transcript](contracts/TRANSCRIPT.md) |
| Intelligence-to-workspace boundary | [Proposals](contracts/PROPOSALS.md) |
| Development and Git | [Workflow](development/WORKFLOW.md) |
| Shared datasets and models | [DVC workflow](data/DATA_MANAGEMENT.md) |
| ASR implementation choices | [Audio documentation](../packages/audio/docs/README.md) |
| ML, LLM and context | [Intelligence documentation](../packages/intelligence/docs/README.md) |
| Storage, schedules and tasks | [Workspace documentation](../packages/workspace/docs/README.md) |
| UI implementation | [Web documentation](../apps/frontend/docs/README.md) |
| Shared English LaTeX report | [W2-Concept](W2-Concept/README.md) |

Keep one authoritative source for each topic. Link to shared contracts instead of copying them.
Module authors may choose an implementation behind an accepted interface; changes to shared behavior
must update the decision record and be reviewed by affected teams.
