"""Conversation use case, independent of the Gemini SDK."""

from meeting_intelligence.ports.chat import ChatSession


class MeetingAgent:
    def __init__(self, session: ChatSession) -> None:
        self._session = session

    def reply(self, message: str) -> str:
        message = message.strip()
        if not message:
            raise ValueError("Message must not be empty")
        return self._session.send_message(message)

    def reset(self) -> None:
        self._session.reset()

    def close(self) -> None:
        self._session.close()
