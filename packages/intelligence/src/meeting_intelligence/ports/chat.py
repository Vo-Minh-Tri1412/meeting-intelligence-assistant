"""Provider-neutral interface for the terminal conversation prototype."""

from typing import Protocol


class AgentError(RuntimeError):
    """An actionable message safe to display without provider payloads or credentials."""


class ChatSession(Protocol):
    def send_message(self, message: str) -> str: ...

    def reset(self) -> None: ...

    def close(self) -> None: ...
