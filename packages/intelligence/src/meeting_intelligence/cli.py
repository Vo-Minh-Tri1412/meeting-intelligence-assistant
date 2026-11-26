"""Manual LLM playground: interactive chat or one text/transcript request."""

import argparse
import sys
from pathlib import Path

from pydantic import ValidationError

from meeting_intelligence.adapters.llm.providers.deepseek import DeepSeekSession
from meeting_intelligence.adapters.llm.providers.gemini import GeminiSession
from meeting_intelligence.application.agent import MeetingAgent
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.prompts.meeting import PROMPT_VERSION
from meeting_intelligence.settings import AgentSettings


def _interactive(agent: MeetingAgent) -> int:
    print("Lệnh: /reset xoá hội thoại; /exit thoát. Lịch sử chỉ nằm trong RAM.")
    while True:
        try:
            message = input("\nBạn> ").strip()
        except EOFError:
            return 0
        if message == "/exit":
            return 0
        if message == "/reset":
            agent.reset()
            print("Đã xoá lịch sử hội thoại.")
        elif message:
            try:
                print(f"\nAgent> {agent.reply(message)}")
            except AgentError as exc:
                print(f"Lỗi: {exc}", file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Module 2: meeting agent")
    parser.add_argument("--profile", choices=["fast", "deep"], default="fast")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--prompt", help="Send one message then exit")
    source.add_argument("--file", type=Path, help="Send a UTF-8 transcript then exit")
    source.add_argument("--check", action="store_true", help="Check config locally; no API call")
    args = parser.parse_args(argv)
    try:
        settings = AgentSettings()
        selected = settings.profile(args.profile)
        if args.check:
            print(f"Profile: {selected.name}; model: {selected.model}; effort: {selected.effort}")
            print(f"API key: {'configured' if selected.api_key else 'missing'}")
            print(f"Prompt: {PROMPT_VERSION}; timezone: {settings.meeting_timezone}")
            return 0 if selected.api_key else 1
        message = args.prompt
        if args.file is not None:
            message = args.file.read_text(encoding="utf-8-sig")
        if message is not None and not message.strip():
            raise AgentError("Nội dung rỗng. Hãy nhập prompt hoặc transcript.")
        session = DeepSeekSession if selected.provider == "deepseek" else GeminiSession
        agent = MeetingAgent(session(settings, args.profile))
        try:
            if message is not None:
                print(agent.reply(message))
                return 0
            print(f"Meeting Agent | {selected.name} | {selected.model} | {selected.effort}")
            return _interactive(agent)
        finally:
            agent.close()
    except ValidationError:
        print("Cấu hình .env không hợp lệ. Xem .env.example và README của module 2.", file=sys.stderr)
        return 2
    except (OSError, UnicodeError):
        print("Không đọc được file transcript UTF-8. Kiểm tra đường dẫn và mã hoá.", file=sys.stderr)
        return 2
    except AgentError as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nĐã dừng agent.")
        return 130
