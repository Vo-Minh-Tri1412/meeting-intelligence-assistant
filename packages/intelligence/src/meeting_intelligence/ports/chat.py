"""Provider-neutral interface for the terminal conversation prototype."""

from typing import Protocol


class AgentError(RuntimeError):
    """An actionable message safe to display without provider payloads or credentials."""


class PromptBudgetError(AgentError):
    """The local character limit prevented an inference request from being sent."""


class ChatSession(Protocol):
    def send_message(self, message: str) -> str: ...

    def reset(self) -> None: ...

    def close(self) -> None: ...
