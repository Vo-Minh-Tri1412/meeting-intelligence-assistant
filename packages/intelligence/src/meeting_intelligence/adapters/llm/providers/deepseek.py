"""DeepSeek Responses transport for structured meeting analysis and CLI chat."""

import logging

import httpx
from pydantic import BaseModel

from meeting_intelligence.adapters.llm.providers.proposals import (
    AnalysisConfig,
    StructuredProposalAnalyzer,
)
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.prompts.meeting import system_instruction
from meeting_intelligence.settings import AgentSettings, ProfileName

logger = logging.getLogger(__name__)


class DeepSeekClient:
    def __init__(self, settings: AgentSettings, profile: ProfileName) -> None:
        selected = settings.profile(profile)
        if selected.provider != "deepseek" or selected.api_key is None:
            raise AgentError("Missing DeepSeek API key. Set DEEPSEEK_API_KEY in .env and retry.")
        self.last_response_id: str | None = None
        self._model = selected.model
        self._effort = selected.effort
        self._max_tokens = settings.deepseek_max_output_tokens
        self._client = httpx.Client(
            base_url="https://api.deepseek.com",
            headers={"Authorization": f"Bearer {selected.api_key.get_secret_value()}"},
            timeout=settings.deepseek_timeout_ms / 1000,
        )

    def generate(
        self,
        prompt: str | list[dict[str, str]],
        instruction: str,
        *,
        schema: type[BaseModel] | None = None,
        max_tokens: int | None = None,
    ) -> str:
        payload = {
            "model": self._model,
            "input": prompt,
            "instructions": instruction,
            "reasoning": {"effort": self._effort},
            "max_output_tokens": max_tokens or self._max_tokens,
        }
        if schema is not None:
            payload["text"] = {"format": {
                "type": "json_schema",
                "name": schema.__name__,
                "schema": schema.model_json_schema(),
            }}
        self.last_response_id = None
        try:
            response = self._client.post("/responses", json=payload)
            response.raise_for_status()
            body = response.json()
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            logger.warning("DeepSeek upstream HTTP %s model=%s", status, self._model)
            messages = {
                400: "DeepSeek rejected the request. Check the model and output format.",
                401: "DeepSeek API key authentication failed. Check DEEPSEEK_API_KEY in .env.",
                402: "DeepSeek account balance is insufficient.",
                403: "DeepSeek API key lacks permission to use this model.",
                429: "DeepSeek API rate limit reached. Wait a moment and retry.",
            }
            raise AgentError(messages.get(status, f"DeepSeek service returned HTTP {status}.")) from None
        except httpx.HTTPError:
            raise AgentError("Unable to reach DeepSeek API or the request timed out.") from None
        except ValueError:
            raise AgentError("DeepSeek returned an invalid response.") from None

        if not isinstance(body, dict) or body.get("status") != "completed":
            raise AgentError(
                "DeepSeek did not complete the response. Check DEEPSEEK_MAX_OUTPUT_TOKENS "
                "or analyze a shorter transcript."
            )
        try:
            text = "".join(
                part["text"]
                for item in body["output"] if item["type"] == "message"
                for part in item["content"] if part["type"] == "output_text"
            ).strip()
        except (KeyError, TypeError):
            raise AgentError("DeepSeek returned an invalid response.") from None
        if not text:
            raise AgentError("DeepSeek returned an empty response. Please retry.")
        self.last_response_id = body.get("id")
        return text

    def close(self) -> None:
        self._client.close()


class DeepSeekProposalAnalyzer(StructuredProposalAnalyzer):
    provider = "deepseek"
    provider_label = "DeepSeek"

    def __init__(self, settings: AgentSettings, profile: ProfileName = "deep") -> None:
        super().__init__(settings)
        self._client = DeepSeekClient(settings, profile)

    def _generate(
        self, prompt: str, *, config: AnalysisConfig | None = None
    ) -> tuple[str, None]:
        config = config or self._config
        self._check_prompt(prompt, config)
        text = self._client.generate(
            prompt, config.system_instruction, schema=config.response_schema,
        )
        self.last_response_id = self._client.last_response_id
        return text, None

    def close(self) -> None:
        self._client.close()


class DeepSeekSession:
    def __init__(self, settings: AgentSettings, profile: ProfileName = "fast") -> None:
        self._client = DeepSeekClient(settings, profile)
        self._instruction = system_instruction(settings.meeting_timezone)
        self._limit = settings.gemini_max_history_chars
        self._history: list[dict[str, str]] = []

    def send_message(self, message: str) -> str:
        user = {"role": "user", "content": message}
        messages = [*self._history, user]
        if len(self._instruction) + sum(len(item["content"]) for item in messages) > self._limit:
            raise AgentError("Vượt giới hạn hội thoại. Dùng /reset hoặc gửi transcript ngắn hơn.")
        answer = self._client.generate(messages, self._instruction)
        self._history.extend([user, {"role": "assistant", "content": answer}])
        return answer

    def reset(self) -> None:
        self._history.clear()

    def close(self) -> None:
        self._client.close()
