"""Tests for canonical ASR MVP configuration, factory, and full lifecycle (Phase 7C.5.4.4 Work Package D)."""

from __future__ import annotations

import importlib.util

import numpy as np
import pytest

from meeting_audio.asr import (
    CanonicalASRConfig,
    DualTrackASRCoordinator,
    TranscriptEvent,
    create_canonical_coordinator,
)
from meeting_audio.paths import models_root, project_root


def _has_real_models() -> bool:
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    project_root()
    s01_dir = models_root() / "S01_Zipformer_30M" / "streaming"
    s02_dir = models_root() / "S02_Zipformer_150M"
    return (
        (s01_dir / "encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx").is_file()
        and (s02_dir / "encoder-epoch-11-avg-2.int8.onnx").is_file()
    )


def test_canonical_config_defaults() -> None:
    """Verify CanonicalASRConfig enforces all gate-accepted and benchmark-verified defaults."""
    cfg = CanonicalASRConfig()
    assert cfg.sample_rate == 16000
    assert cfg.streaming_chunk_ms == 100.0
    assert cfg.s01_config.profile.value == "S01_STREAM_CHUNK32_T4"
    assert cfg.s01_config.num_threads == 1
    assert cfg.s01_config.blank_penalty == 0.0
    assert cfg.s02_config.model_variant == "S02_OFF_INT8_T4"
    assert cfg.s02_config.num_threads == 2
    assert cfg.s02_config.blank_penalty == 0.0
    assert cfg.s02_scheduler_config.max_workers == 2
    assert cfg.s02_scheduler_config.max_queue_size == 4
    assert cfg.s06b_config.num_threads == 2
    assert cfg.s06b_config.beam_size == 1
    assert cfg.s06b_scheduler_config.max_workers == 1
    assert cfg.s06b_scheduler_config.max_queue_size == 2
    assert cfg.state_machine_config.hangover_ms == 150.0
    assert cfg.state_machine_config.min_silence_ms == 100.0


@pytest.mark.skipif(not _has_real_models() or importlib.util.find_spec("faster_whisper") is None
                   or not (models_root() / "S06_PhoWhisper/S06B_SMALL/ct2_int8/model.bin").is_file(),
                   reason="Three-track models/runtime unavailable")
def test_create_canonical_coordinator_lifecycle() -> None:
    """Verify end-to-end lifecycle using create_canonical_coordinator with real models."""
    events: list[TranscriptEvent] = []

    coord = create_canonical_coordinator(
        session_id="canonical-lifecycle-test",
        event_listener=events.append,
        enable_s06b_refinement=True,
    )

    assert isinstance(coord, DualTrackASRCoordinator)
    assert coord.session_id == "canonical-lifecycle-test"

    # Synthetic tone burst that triggers VAD and S01
    sr = 16000
    dur_s = 1.0
    t = np.arange(int(sr * dur_s), dtype=np.float32) / float(sr)
    waveform = (0.3 * np.sin(2.0 * np.pi * 300.0 * t)).astype(np.float32)

    chunk_size = int(round(0.100 * sr))
    for off in range(0, len(waveform), chunk_size):
        coord.feed_audio(waveform[off : off + chunk_size], first_sample_index=off)

    coord.flush()
    coord.wait_for_offline(timeout=5.0)
    coord.wait_for_refinements(timeout=10.0)

    # Clean shutdown
    coord.close()
    assert coord._is_closed is True

    # Repeated close is idempotent
    coord.close()


@pytest.mark.skipif(not _has_real_models(), reason="Sherpa-ONNX real models unavailable")
def test_create_canonical_coordinator_dual_track_only() -> None:
    """Verify factory instantiation with enable_s06b_refinement=False runs clean dual-track."""
    coord = create_canonical_coordinator(
        session_id="canonical-dual-track-test",
        enable_s06b_refinement=False,
    )

    assert coord.has_refinement is False
    coord.close()
