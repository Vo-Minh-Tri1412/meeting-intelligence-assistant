# Intelligence package — Gemini agent starter

Module 2 implements structured post-meeting `ProposalBatch` v0.1 synthesis (`GeminiProposalAnalyzer` + `normalize_proposal_batch`), a Python terminal conversation agent (`meeting-agent`) using the official `google-genai` SDK, conversation annotation suggestions, and the PyTorch two-head ML router baseline. Note: `meeting-agent` itself produces conversational text rather than workspace writes; structured [proposal batches](../../docs/contracts/PROPOSALS.md) are produced by `GeminiProposalAnalyzer` and applied only after human approval in the web workspace.

## Run from the repository root

```powershell
uv sync --locked
# Only when .env does not exist:
Copy-Item .env.example .env
```

Set `GEMINI_API_KEY` in `.env` (ignored by Git). Get a key from
[Google AI Studio](https://aistudio.google.com/apikey). Both profiles use this shared key;
`FAST_LLM_API_KEY` and `DEEP_LLM_API_KEY` optionally override it. Never put keys in prompts.

```powershell
# Local config check; does not contact Google or display the key:
uv run --locked meeting-agent --check

# Interactive conversation (default: fast):
uv run --locked meeting-agent

# One request and exit:
uv run --locked meeting-agent --prompt 'Quân phụ trách báo cáo. Còn thiếu thông tin gì?'

# Read a UTF-8 transcript, including multiple lines:
uv run --locked meeting-agent --file runtime/transcript.txt

# Manually select the distinct deep model:
uv run --locked meeting-agent --profile deep
```

Equivalent module entry point: `uv run --locked python -m meeting_intelligence`.
In chat, `/reset` clears the conversation; `/exit` or Ctrl+C exits. History is held in RAM
and sent with subsequent turns. Nothing is saved to disk. A failed/blocked/truncated response
does not enter history. At the character limit, the agent asks for a reset instead of
silently discarding context. This character guard is a starter limit, not token budgeting.

API requests send the supplied text and conversation to Google and use the key's quota.
The CLI makes one attempt per message, with no automatic retries or model escalation.
`--check` is local only; use a short `--prompt` to check credentials and model access live.
Missing keys, quota, unavailable models and connection errors produce actionable messages
without raw provider payloads.

## Configuration

| Setting | Starter value |
|---|---|
| `FAST_LLM_MODEL` / `FAST_LLM_EFFORT` | `gemini-3.5-flash-lite` / `low` |
| `DEEP_LLM_MODEL` / `DEEP_LLM_EFFORT` | `gemini-3.8-flash` / `high` |
| `MEETING_TIMEZONE` | `Asia/Ho_Chi_Minh` |
| `GEMINI_TIMEOUT_MS` | `60000` |
| `GEMINI_MAX_OUTPUT_TOKENS` | `4096` |
| `GEMINI_MAX_HISTORY_CHARS` | `60000` |

Model IDs are configurable. These defaults follow Google's current
[model catalog](https://ai.google.dev/gemini-api/docs/models); account access and quota must
still be verified with a live request. Both selected models must support the configured
thinking level. The prompt requires explicit meeting/utterance date metadata before resolving
relative dates such as “tomorrow”; a timezone alone is insufficient.

## Where to develop next

- `src/meeting_intelligence/prompts/meeting.py`: starting system instructions.
- `src/meeting_intelligence/application/agent.py`: conversation use case.
- `src/meeting_intelligence/ports/chat.py`: provider-neutral chat interface.
- `src/meeting_intelligence/adapters/llm/providers/gemini.py`: SDK and history handling.
- `src/meeting_intelligence/settings.py`: environment settings.

Dataset acquisition, annotation preparation and an untrained PyTorch two-head baseline are
now implemented. See the [ML workflow](docs/ml/README.md) and
[dataset registry](../../docs/data/INTELLIGENCE_DATASETS.md). Training is gated by reviewed
labels and an explicit `--execute` flag; it has not been run.

The live ML gate, automatic mid-meeting routing/escalation, RAG, and streaming state checkpoints remain future work (`GeminiProposalAnalyzer` + `validator.py` currently power post-meeting and uploaded-media proposal batches). Torch remains an optional ML extra in its separate `.venv-ml` / GPU environment; Gemini API requests themselves need no local GPU.

## Verify without API calls

```powershell
uv run --locked pytest packages/intelligence/tests
uv run --locked ruff check packages/intelligence
```

Tests run the real SDK against `httpx.MockTransport` with fictional credentials. See the
[module documentation](docs/README.md), [shared decisions](../../docs/decisions/PROJECT.md)
and [development workflow](../../docs/development/WORKFLOW.md) for integration boundaries.
