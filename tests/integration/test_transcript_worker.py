"""Exercise the worker's real stdin/stdout boundary used by Express."""

import json
import os
import subprocess
import sys


def test_worker_reads_utf8_json_regardless_of_python_pipe_encoding(tmp_path):
    text = "Gửi báo cáo vào thứ Sáu."
    env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
    for name in ("GEMINI_API_KEY", "DEEPSEEK_API_KEY", "FAST_LLM_API_KEY", "DEEP_LLM_API_KEY"):
        env[name] = ""
    result = subprocess.run(
        [sys.executable, "-m", "meeting_api.transcript_job"],
        input=json.dumps({"rawText": text}, ensure_ascii=False).encode("utf-8"),
        env=env,
        cwd=tmp_path,
        capture_output=True,
        check=True,
        timeout=30,
    )
    output = json.loads(result.stdout)
    assert output["transcripts"][0]["text"] == text
    assert output["assistant_status"] == "failed"
    assert output["proposal_batch"] is None
