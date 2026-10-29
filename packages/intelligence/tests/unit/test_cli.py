"""Configuration and CLI entry-point checks without real credentials or requests."""

import pytest
from pydantic import ValidationError

from meeting_intelligence import cli
from meeting_intelligence.adapters.llm.providers.gemini import GeminiSession
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings


def test_dotenv_loads_shared_key_and_profile_override_without_exposing_them(tmp_path):
    path = tmp_path / ".env"
    path.write_text(
        "GEMINI_API_KEY=fixture-shared\nDEEP_LLM_API_KEY=fixture-deep\n", encoding="utf-8",
    )
    settings = AgentSettings(_env_file=path)
    assert settings.profile("fast").api_key.get_secret_value() == "fixture-shared"
    assert settings.profile("deep").api_key.get_secret_value() == "fixture-deep"
    assert "fixture-shared" not in repr(settings)
    assert "fixture-deep" not in repr(settings)
    with pytest.raises(ValidationError):
        AgentSettings(_env_file=None, fast_llm_model="same", deep_llm_model="same")


def test_missing_key_fails_before_client_creation(monkeypatch):
    def unexpected_client(**kwargs):
        pytest.fail("No SDK client should be created without a key")

    monkeypatch.setattr("google.genai.Client", unexpected_client)
    settings = AgentSettings(_env_file=None, gemini_api_key="", fast_llm_api_key=" ")
    with pytest.raises(AgentError, match="GEMINI_API_KEY"):
        GeminiSession(settings)


def test_check_is_local_and_hides_key(monkeypatch, capsys):
    monkeypatch.setattr(cli, "AgentSettings", lambda: AgentSettings(
        _env_file=None, gemini_api_key="fixture-never-display",
    ))
    assert cli.main(["--check"]) == 0
    output = capsys.readouterr().out
    assert "configured" in output
    assert "fixture-never-display" not in output


def test_file_mode_preserves_unicode_and_closes_agent(monkeypatch, tmp_path, capsys):
    messages = []
    closed = []

    class FakeSession:
        def __init__(self, settings, profile):
            assert profile == "deep"

        def send_message(self, message):
            messages.append(message)
            return "Đề xuất giao việc cho Quân."

        def close(self):
            closed.append(True)

    monkeypatch.setattr(cli, "GeminiSession", FakeSession)
    monkeypatch.setattr(cli, "AgentSettings", lambda: AgentSettings(_env_file=None))
    transcript = tmp_path / "transcript.txt"
    transcript.write_text("Quân nộp báo cáo thứ Sáu.", encoding="utf-8-sig")
    assert cli.main(["--profile", "deep", "--file", str(transcript)]) == 0
    assert messages == ["Quân nộp báo cáo thứ Sáu."]
    assert closed == [True]
    assert "Đề xuất" in capsys.readouterr().out


def test_interactive_reset_and_exit(monkeypatch, capsys):
    calls = []

    class FakeSession:
        def __init__(self, settings, profile):
            pass

        def send_message(self, message):
            calls.append(message)
            return "Xin chao."

        def reset(self):
            calls.append("RESET")

        def close(self):
            calls.append("CLOSED")

    lines = iter(["Xin chao", "/reset", "/exit"])
    monkeypatch.setattr("builtins.input", lambda _: next(lines))
    monkeypatch.setattr(cli, "GeminiSession", FakeSession)
    monkeypatch.setattr(cli, "AgentSettings", lambda: AgentSettings(_env_file=None))
    assert cli.main([]) == 0
    assert calls == ["Xin chao", "RESET", "CLOSED"]


@pytest.mark.parametrize("args", [["--prompt", " "], ["--file", "missing-transcript.txt"]])
def test_invalid_input_exits_without_creating_a_session(monkeypatch, args, capsys):
    def unexpected_session(*args):
        pytest.fail("Invalid input must not initialize a session")

    monkeypatch.setattr(cli, "GeminiSession", unexpected_session)
    monkeypatch.setattr(cli, "AgentSettings", lambda: AgentSettings(_env_file=None))
    assert cli.main(args) != 0
