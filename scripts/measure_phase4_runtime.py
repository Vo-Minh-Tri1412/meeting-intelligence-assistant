"""Connected multi-session long-meeting workload; all acoustic models are doubles.

Requires MIA_VAD_ASR_SOURCE_ROOT. Existing VAD/coordinator/projector and actual
diarizer/registry logic run; fixed synthetic embeddings do NOT measure DER.
"""

import argparse
import asyncio
import ctypes
import gc
import importlib.util
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

from meeting_api._audio_integration import release_completed_audio
from meeting_api.main import create_app
from meeting_api.settings import Settings
from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.domain.speaker_turn import SpeakerEmbedding


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rss_bytes():
    if sys.platform != "win32":
        return None
    class Counters(ctypes.Structure):
        _fields_ = [("cb", ctypes.c_ulong), ("faults", ctypes.c_ulong)] + [
            (name, ctypes.c_size_t) for name in ("peak_ws", "ws", "peak_paged", "paged",
                "peak_nonpaged", "nonpaged", "pagefile", "peak_pagefile", "private")]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    ctypes.windll.kernel32.GetCurrentProcess.restype = ctypes.c_void_p
    handle = ctypes.windll.kernel32.GetCurrentProcess()
    fn = ctypes.windll.psapi.GetProcessMemoryInfo
    fn.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_ulong]
    if not fn(handle, ctypes.byref(counters), counters.cb):
        raise OSError("GetProcessMemoryInfo failed")
    return counters.ws


async def measure(units=600, sessions=2):
    root = Path(os.environ["MIA_VAD_ASR_SOURCE_ROOT"])
    sys.path.insert(0, str(root))
    external = load("phase4_bench_external", root/"tests/test_dual_track_vad_asr_integration.py")
    helpers = load("phase4_bench_helpers", Path(__file__).resolve().parents[1]/
                   "tests/integration/test_phase3_application_audio.py")
    from ASR.fake_backend import FakeASRBackend

    class BoundedMock(external.MockStreamingBackend):
        # Original test fake keeps every session/chunk for assertions. That
        # fixture logger is not the model memory footprint being evaluated.
        def create_session(self, **kwargs):
            session = super().create_session(**kwargs)
            for old in self.created_sessions[:-1]:
                old._accepted_chunks.clear()
            self.created_sessions[:] = [session]
            return session

    class BoundedOffline(FakeASRBackend):
        # The fake's test audit records every ASRRequest (and thus crop audio).
        # Keep one request here; do not mistake fixture logging for model RSS.
        def transcribe(self, request):
            result = super().transcribe(request)
            self.recorded_requests[:] = self.recorded_requests[-1:]
            return result

    class FixedEmbedding:
        def extract(self, audio_slice):
            return SpeakerEmbedding(np.array([1., 0., 0.], dtype=np.float32),
                                    speech_duration_ms=audio_slice.duration_ms, confidence=.9)

    app = create_app(Settings(_env_file=None, completed_audio_enabled=True))
    bindings, clients, stats = [], [], []
    for index in range(sessions):
        identity = f"phase4-session-{index}"
        producer = external.DualTrackASRCoordinator(BoundedMock(), BoundedOffline(with_words=False),
                                                    session_id=identity)
        client = helpers.Client()
        app.state.rooms.rooms[identity].append(client)
        binding = app.state.attach_completed_audio(identity, producer,
            PyannoteDiarizer(extractor=FixedEmbedding()), producer_lifecycle=True,
            experimental_speakers=index % 2 == 1)
        bindings.append(binding)
        clients.append(client)
        stats.append({"session": identity, "experimental_speakers": index % 2 == 1,
            "final_units": 0, "confirmed_units": 0, "false_named_units": 0,
            "max_records": 0, "max_events": 0, "max_contents": 0, "max_crop_bytes": 0,
            "max_fake_backend_requests": 0})
    audio = helpers.waveform(16000)
    times, memory, gc_pauses = [], [], []
    wall_start, cpu_start = time.perf_counter(), time.process_time()
    for unit in range(units):
        async def step(index):
            binding, client = bindings[index], clients[index]
            start = time.perf_counter()
            await binding.feed(audio, first_sample_index=unit*len(audio))
            times.append((time.perf_counter()-start)*1000)
            final = [m["segment"] for m in client.messages if m["segment"]["is_final"]]
            assert len(final) == 1 and final[0]["sequence"] == unit+1
            stat = stats[index]
            stat["final_units"] += 1
            stat["confirmed_units"] += final[0]["speaker_id"] is not None
            stat["false_named_units"] += final[0]["speaker_id"] not in (None, "e0:speaker-01")
            client.messages.clear()
            records = binding.coordinator.get_all_utterances()
            state = binding.bridge.router.fsm._reliable_state
            stat["max_records"] = max(stat["max_records"], len(records))
            stat["max_fake_backend_requests"] = max(stat["max_fake_backend_requests"], len(
                binding.coordinator.offline_service.backend.recorded_requests))
            stat["max_events"] = max(stat["max_events"], len(binding.coordinator.get_events()))
            stat["max_contents"] = max(stat["max_contents"], len(state.contents))
            stat["max_crop_bytes"] = max(stat["max_crop_bytes"], sum(
                r.segment_audio.waveform.nbytes for r in records if r.segment_audio is not None))
        await asyncio.gather(*(step(i) for i in range(sessions)))
        if unit % 100 == 99:
            start = time.perf_counter()
            gc.collect()
            gc_pauses.append((time.perf_counter()-start)*1000)
            memory.append({"units_per_session": unit+1, "working_set_bytes": rss_bytes()})
    wall, cpu = time.perf_counter()-wall_start, time.process_time()-cpu_start
    for binding in bindings:
        await release_completed_audio(app, binding.coordinator.session_id)
    return {"scope": "actual connected app/VAD/coordinator/projector/diarizer logic; fake streaming/offline acoustics and fixed embeddings",
            "units_per_session": units, "sessions": sessions,
            "simulated_audio_minutes_per_session": units*3/60,
            "wall_seconds": wall, "cpu_seconds": cpu, "throughput_units_per_second": units*sessions/wall,
            "feed_p50_ms": float(np.percentile(times, 50)), "feed_p95_ms": float(np.percentile(times, 95)),
            "feed_max_ms": max(times), "gc_pause_max_ms": max(gc_pauses, default=0),
            "memory_samples": memory, "sessions_after_release": len(app.state.completed_audio_sessions),
            "identity_tombstones": len(app.state.retired_completed_rooms), "per_session": stats,
            "design_targets": {"retained_records_per_session": 33, "bulk_feed_p95_ms": 250,
                               "meaning": "structural workload design targets, not production SLA"},
            "real_model_wer_cer_der_latency_gpu": "NOT VERIFIED",
            "speaker_adversarial_fixture": {"units": 8, "wrong_public_labels": 5,
                "meaning": "unit test: systematic recognizer error survives temporal support confirmation"}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--units", type=int, default=600)
    parser.add_argument("--sessions", type=int, default=2)
    args = parser.parse_args()
    if args.units < 1 or args.sessions < 1:
        parser.error("units and sessions must be positive")
    print(json.dumps(asyncio.run(measure(args.units, args.sessions)), indent=2))
