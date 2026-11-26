"""Run the same audio-analysis use case as the HTTP endpoint, without starting a server."""

import argparse
from datetime import datetime
from pathlib import Path

from meeting_api.orchestration.audio_analysis import AudioAnalysisService
from meeting_audio.settings import AudioSettings
from meeting_intelligence.adapters.llm.providers.deepseek import DeepSeekSession
from meeting_intelligence.adapters.llm.providers.gemini import GeminiSession
from meeting_intelligence.application.agent import MeetingAgent
from meeting_intelligence.settings import AgentSettings


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="PCM 16-bit WAV; full meetings are read in blocks")
    parser.add_argument("--meeting-id", default="audio-demo")
    parser.add_argument("--invoke-llm", action="store_true", help="Send the finalized transcript to the configured LLM")
    parser.add_argument("--profile", choices=("fast", "deep"), default="fast")
    parser.add_argument("--meeting-started-at", type=datetime.fromisoformat)
    parser.add_argument("--env-file", type=Path, help="Optional local LLM configuration file")
    parser.add_argument("--output", type=Path, help="Write a new JSON result; existing files are preserved")
    args = parser.parse_args()

    def agent(profile):
        settings = AgentSettings(_env_file=args.env_file) if args.env_file else AgentSettings()
        session = DeepSeekSession if settings.profile(profile).provider == "deepseek" else GeminiSession
        return MeetingAgent(session(settings, profile))

    audio_settings = AudioSettings(_env_file=args.env_file) if args.env_file else AudioSettings()
    service = AudioAnalysisService(agent_factory=agent, audio_settings=audio_settings)
    try:
        result = service.analyze(args.file, args.meeting_id,
                                 invoke_llm=args.invoke_llm, profile=args.profile,
                                 meeting_started_at=args.meeting_started_at)
        data = result.model_dump_json(indent=2)
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            with args.output.open("x", encoding="utf-8") as stream:
                stream.write(data + "\n")
            print(f"Saved {len(result.transcripts)} segments to {args.output}")
        else:
            print(data)
        if result.assistant_status == "failed":
            raise SystemExit(2)
    except (ValueError, RuntimeError, OSError) as exc:
        parser.exit(1, f"Audio analysis failed: {exc}\n")


if __name__ == "__main__":
    main()
