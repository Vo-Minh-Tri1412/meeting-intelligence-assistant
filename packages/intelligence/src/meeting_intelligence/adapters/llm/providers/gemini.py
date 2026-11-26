"""Gemini Developer API adapter with local, explicitly bounded conversation history."""

import httpx
from google import genai
from google.genai import errors, types

from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.prompts.meeting import system_instruction
from meeting_intelligence.settings import AgentSettings, ProfileName


class GeminiSession:
    def __init__(self, settings: AgentSettings, profile: ProfileName = "fast") -> None:
        selected = settings.profile(profile)
        if selected.provider != "gemini":
            raise AgentError("Select the Gemini provider to use the Gemini adapter.")
        if selected.api_key is None:
            raise AgentError("Thiếu API key. Điền GEMINI_API_KEY trong .env rồi chạy lại.")
        self._model = selected.model
        self._limit = settings.gemini_max_history_chars
        self._instruction = system_instruction(settings.meeting_timezone)
        self._history: list[types.Content] = []
        self._config = types.GenerateContentConfig(
            system_instruction=self._instruction,
            max_output_tokens=settings.gemini_max_output_tokens,
            thinking_config=types.ThinkingConfig(thinking_level=selected.effort.upper()),
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )
        self._client = genai.Client(
            vertexai=False,
            api_key=selected.api_key.get_secret_value(),
            http_options=types.HttpOptions(
                timeout=settings.gemini_timeout_ms,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )

    def send_message(self, message: str) -> str:
        user = types.Content(role="user", parts=[types.Part.from_text(text=message)])
        contents = [*self._history, user]
        text_size = len(self._instruction) + sum(
            len(part.text or "") for content in contents for part in content.parts or []
        )
        if text_size > self._limit:
            raise AgentError(
                "Vượt giới hạn hội thoại. Dùng /reset hoặc gửi transcript ngắn hơn; "
                "agent không tự cắt bỏ ngữ cảnh."
            )
        try:
            response = self._client.models.generate_content(
                model=self._model, contents=contents, config=self._config,
            )
        except errors.APIError as exc:
            messages = {
                400: "Gemini từ chối request. Kiểm tra API key, model và thinking level trong .env.",
                401: "Gemini không xác thực được API key. Kiểm tra key trong .env.",
                403: "API key không có quyền truy cập. Kiểm tra project và quyền Gemini API.",
                404: "Model không khả dụng. Đổi model trong .env theo Google AI Studio.",
                429: "Gemini hết quota hoặc bị giới hạn tần suất. Kiểm tra quota và thử lại sau.",
            }
            fallback = f"Gemini đang gặp lỗi (HTTP {exc.code}). Hãy thử lại sau."
            raise AgentError(messages.get(exc.code, fallback)) from None
        except httpx.HTTPError:
            raise AgentError("Không kết nối được Gemini hoặc request hết thời gian.") from None

        candidates = response.candidates or []
        if not candidates or candidates[0].finish_reason != types.FinishReason.STOP:
            raise AgentError(
                "Gemini không trả lời hoàn chỉnh (bị chặn hoặc hết token). "
                "Lịch sử chưa thay đổi; thử nội dung ngắn hơn hoặc tăng output token."
            )
        content = candidates[0].content
        text = "".join(
            part.text or "" for part in (content.parts or []) if not part.thought
        ).strip() if content else ""
        if not text:
            raise AgentError("Gemini trả về rỗng. Lịch sử chưa thay đổi; hãy thử lại.")
        # Preserve complete model Content, including thought signatures, only on success.
        self._history.extend([user, content])
        return text

    def reset(self) -> None:
        self._history.clear()

    def close(self) -> None:
        self._client.close()
