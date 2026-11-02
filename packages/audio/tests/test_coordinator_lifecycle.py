"""Regression coverage for worker joins, tail flushing and backend ownership."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from test_asr_edge_cases_consolidation import MockHandoffBuffer, make_test_segment
from test_dual_track_vad_asr_integration import ControllableOfflineBackend, MockStreamingBackend

from meeting_audio.asr.coordinator import DualTrackASRCoordinator


@pytest.mark.parametrize("operation", ["reset", "resync"])
def test_lifecycle_drains_inflight_worker_without_holding_callback_lock(operation):
    # A child isolates a future deadlock from pytest's non-daemon executor threads.
    code = f"""
import os, threading
from test_asr_offline_scheduler import ControllableMockBackend, make_dummy_speech_segment
from test_dual_track_vad_asr_integration import MockStreamingBackend
from meeting_audio.asr.coordinator import DualTrackASRCoordinator
b = ControllableMockBackend()
c = DualTrackASRCoordinator(streaming_backend=MockStreamingBackend(), offline_service=b,
                           sample_rate=16000, async_offline=True)
c._utterances[0].segment_audio = make_dummy_speech_segment(0)
c.offline_scheduler.schedule(0, c._utterances[0].segment_audio)
assert b.blocked_event.wait(2)
errors = []
def transition():
    try:
        c.{operation}({'' if operation == 'reset' else '20000'})
    except Exception as e:
        errors.append(repr(e))
t = threading.Thread(target=transition, daemon=True)
t.start()
b.unblock_event.set()
t.join(3)
if t.is_alive():
    os._exit(2)
assert not errors, errors
assert c.offline_scheduler.outstanding_count == 0
c.close()
"""
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).parent)}
    result = subprocess.run([sys.executable, "-c", code], env=env,
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("owned", [False, True])
def test_close_flushes_tail_and_respects_shared_backend_ownership(owned):
    stream = MockStreamingBackend()
    offline = ControllableOfflineBackend()
    handoff = MockHandoffBuffer()
    handoff.inject_segment(make_test_segment(0))
    coordinator = DualTrackASRCoordinator(
        streaming_backend=stream, offline_service=offline, handoff_buffer=handoff,
        close_backends=owned,
    )
    coordinator.close()
    coordinator.close()
    assert len(offline.received_requests) == 1
    assert coordinator.get_utterance(0).offline_raw_result is not None
    assert stream.is_closed is owned


def test_factory_closes_already_created_backends_when_next_backend_fails(monkeypatch):
    from meeting_audio.asr import config

    streaming = MockStreamingBackend()
    monkeypatch.setattr(config, "SherpaZipformerStreamingBackend", lambda _: streaming)

    def fail(_):
        raise RuntimeError("fixture initialization failure")

    monkeypatch.setattr(config, "SherpaZipformerOfflineBackend", fail)
    with pytest.raises(RuntimeError, match="fixture initialization"):
        config.create_canonical_coordinator()
    assert streaming.is_closed
