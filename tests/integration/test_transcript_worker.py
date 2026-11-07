"""Exercise the Node-to-Python JSON boundary without provider calls."""

import json
import os
import subprocess
import sys


def test_piped_vietnamese_transcript_ignores_windows_console_encoding():
    text = "Quân phụ trách báo cáo, hạn ngày mai."
    payload = {
        "meetingId": "utf8-pipe-check",
        "profile": "fast",
        "rawText": f"[00:05] Trí: {text}",
    }
    env = {
        **os.environ,
        "PYTHONIOENCODING": "cp932",
        "GEMINI_API_KEY": "",
        "FAST_LLM_API_KEY": "",
        "DEEP_LLM_API_KEY": "",
        "FAST_LLM_MODEL": "fixture-fast",
        "DEEP_LLM_MODEL": "fixture-deep",
    }
    completed = subprocess.run(
        [sys.executable, "-m", "meeting_api.transcript_job"],
        input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )

    assert completed.returncode == 0, completed.stderr.decode("utf-8", errors="replace")
    result = json.loads(completed.stdout.decode("utf-8"))
    assert result["transcripts"][0]["speaker_id"] == "Trí"
    assert result["transcripts"][0]["text"] == text
    assert result["assistant_status"] == "failed"
    assert "Missing Gemini API key" in result["assistant_error"]
