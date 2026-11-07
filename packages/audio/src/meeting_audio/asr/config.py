"""Canonical MVP Runtime Configuration and Factory for Three-Track ASR (Phase 7C.5.4.4 Work Package D).

Provides:
- CanonicalASRConfig: Complete validated configuration holding all production defaults.
- create_canonical_coordinator: Factory constructing a fully wired, production-grade
  DualTrackASRCoordinator instance with native S01, S02, and S06B backends and Multi-Band meeting_audio.vad.
"""

from __future__ import annotations

from contextlib import ExitStack
from dataclasses import dataclass, field, replace
from typing import Callable, Optional

from meeting_audio.asr.backends.pho_whisper import PhoWhisperConfig, PhoWhisperOfflineBackend
from meeting_audio.asr.backends.sherpa_offline import (
    SherpaOfflineConfig,
    SherpaZipformerOfflineBackend,
)
from meeting_audio.asr.backends.sherpa_streaming import (
    SherpaZipformerStreamingBackend,
    StreamingASRConfig,
    StreamingChunkProfile,
)
from meeting_audio.asr.coordinator import DualTrackASRCoordinator, TranscriptEvent
from meeting_audio.asr.offline_scheduler import OfflineConfig
from meeting_audio.asr.refinement import RefinementConfig
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
from meeting_audio.vad.state_machine import StateMachineConfig


@dataclass(frozen=True, slots=True)
class CanonicalASRConfig:
    """Canonical runtime configuration object for the Meeting Intelligence Assistant ASR MVP.

    Captures all gate-accepted and benchmark-verified production defaults:
    - Sample rate: 16000 Hz (supports 8000 Hz telephony with internal resampling).
    - Chunk ingestion: 100 ms streaming feed.
    - S01: Zipformer 30M RNN-T Chunk 32 FP16 ONNX, num_threads=1, blank_penalty=0.0.
    - S02: Zipformer 150M INT8 ONNX, num_threads=2, blank_penalty=0.0, bounded queue (workers=2, queue=4).
    - S06B: PhoWhisper SMALL CTranslate2 INT8, num_threads=2, single worker, bounded queue (workers=1, queue=2).
    - VAD State Machine: hangover_ms=150.0, min_silence_ms=100.0 (production defaults retained).
    """

    sample_rate: int = 16000
    streaming_chunk_ms: float = 100.0

    s01_config: StreamingASRConfig = field(
        default_factory=lambda: StreamingASRConfig(
            profile=StreamingChunkProfile.CHUNK32,
            num_threads=1,
            blank_penalty=0.0,
        )
    )

    s02_config: SherpaOfflineConfig = field(
        default_factory=lambda: SherpaOfflineConfig(
            model_variant="S02_OFF_INT8_T4",
            num_threads=2,
            blank_penalty=0.0,
        )
    )

    s02_scheduler_config: OfflineConfig = field(
        default_factory=lambda: OfflineConfig(
            max_workers=2,
            max_queue_size=4,
        )
    )

    s06b_config: PhoWhisperConfig = field(
        default_factory=lambda: PhoWhisperConfig(
            num_threads=2,
            beam_size=1,
        )
    )

    s06b_scheduler_config: RefinementConfig = field(
        default_factory=lambda: RefinementConfig(
            max_workers=1,
            max_queue_size=2,
        )
    )

    state_machine_config: StateMachineConfig = field(
        default_factory=lambda: StateMachineConfig(
            hangover_ms=150.0,
            min_silence_ms=100.0,
        )
    )
    max_segment_seconds: float = 20.0


def create_canonical_coordinator(
    config: Optional[CanonicalASRConfig] = None,
    *,
    session_id: Optional[str] = None,
    event_listener: Optional[Callable[[TranscriptEvent], None]] = None,
    enable_s06b_refinement: bool = True,
    async_offline: bool = True,
) -> DualTrackASRCoordinator:
    """Instantiate and return a production-wired DualTrackASRCoordinator using canonical defaults.

    Parameters:
        config: Canonical runtime configuration (or default CanonicalASRConfig if None).
        session_id: Optional unique identifier for this meeting/session.
        event_listener: Optional callback receiving TranscriptEvent emissions.
        enable_s06b_refinement: Set False to run dual-track only (S01 + S02) without S06B.

    Returns:
        Fully initialized DualTrackASRCoordinator ready for audio ingestion.
    """
    cfg = config or CanonicalASRConfig()
    sr = cfg.sample_rate
    chunk_samples = int(round(cfg.streaming_chunk_ms * 1e-3 * sr))
    if not 1.0 <= cfg.max_segment_seconds <= 60.0:
        raise ValueError("max_segment_seconds must be between 1 and 60")
    padding_ms = 80.0
    speech_limit_ms = cfg.max_segment_seconds * 1000 - 2 * padding_ms
    bounded_vad = replace(
        cfg.state_machine_config,
        max_speech_ms=speech_limit_ms,
        split_search_ms=min(2000.0, speech_limit_ms / 4),
    )

    with ExitStack() as cleanup:
        s01_backend = SherpaZipformerStreamingBackend(cfg.s01_config)
        cleanup.callback(s01_backend.close)
        s02_backend = SherpaZipformerOfflineBackend(cfg.s02_config)
        cleanup.callback(s02_backend.close)
        s06b_backend = None
        if enable_s06b_refinement:
            s06b_backend = PhoWhisperOfflineBackend(cfg.s06b_config)
            cleanup.callback(s06b_backend.close)
        handoff = StreamingAudioHandoffBuffer(
            sample_rate=sr, state_machine_config=bounded_vad,
            pre_roll_ms=padding_ms, post_roll_ms=padding_ms,
        )
        coordinator = DualTrackASRCoordinator(
            streaming_backend=s01_backend, offline_service=s02_backend,
            refinement_service=s06b_backend, sample_rate=sr, session_id=session_id,
            handoff_buffer=handoff, streaming_chunk_samples=chunk_samples,
            event_listener=event_listener, async_offline=async_offline,
            max_offline_workers=cfg.s02_scheduler_config.max_workers,
            max_offline_queue_size=cfg.s02_scheduler_config.max_queue_size,
            refinement_max_workers=cfg.s06b_scheduler_config.max_workers,
            refinement_max_queue_size=cfg.s06b_scheduler_config.max_queue_size,
            close_backends=True,
        )
        cleanup.pop_all()
        return coordinator
