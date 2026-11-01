"""
tests/test_vad_noncausal.py

Unit and integration tests for Offline Non-Causal VAD (VADNonCausalRunner)
and Bidirectional Noise-Floor Fusion.
"""
from __future__ import annotations

import os
import sys
from typing import List

import numpy as np
import pytest

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from VAD.noise_estimator import NoiseConfig, NoiseEstimator  # noqa: E402
from VAD.pipeline.contracts import (  # noqa: E402
    PipelineMode,
    VADDiagnostics,
    VADResult,
    VADSegment,
)
from VAD.pipeline.noncausal import (  # noqa: E402
    VADNonCausalRunner,
    fuse_bidirectional_noise,
    process_noncausal_audio,
)
from VAD.pipeline.offline import VADOfflineRunner  # noqa: E402
from VAD.pipeline.router import VADPipelineRouter  # noqa: E402
from VAD.pipeline.streaming import VADStreamingSession  # noqa: E402


# -----------------------------------------------------------------------------
# Fixtures & Helpers
# -----------------------------------------------------------------------------

def make_sine_wave(freq: float, duration_s: float, sample_rate: int, amplitude: float = 0.5) -> np.ndarray:
    t = np.arange(int(duration_s * sample_rate), dtype=np.float32) / sample_rate
    return amplitude * np.sin(2.0 * np.pi * freq * t)


def make_noise_step_up_audio(sample_rate: int = 16000) -> np.ndarray:
    """Generate audio with quiet noise (0-2s), loud noise (2-4s), and speech-like tone (4-5s)."""
    rng = np.random.RandomState(42)
    n1 = rng.normal(0, 0.005, int(2.0 * sample_rate)).astype(np.float32)
    n2 = rng.normal(0, 0.08, int(2.0 * sample_rate)).astype(np.float32)
    tone = make_sine_wave(400.0, 1.0, sample_rate, amplitude=0.4) + rng.normal(0, 0.08, int(1.0 * sample_rate)).astype(np.float32)
    return np.concatenate([n1, n2, tone])


# -----------------------------------------------------------------------------
# Test Cases
# -----------------------------------------------------------------------------

class TestVADNonCausalContracts:
    """Verify contracts, properties, shapes, and input validation."""

    def test_runner_initialization_and_properties(self):
        runner = VADNonCausalRunner(sample_rate=16000)
        assert runner.sample_rate == 16000
        assert runner.hop_seconds == 0.005
        assert runner.num_bands == 4
        assert runner.mode == PipelineMode.OFFLINE_NONCAUSAL
        assert runner.causal is False
        assert "mode=offline_noncausal" in repr(runner)

    def test_runner_8k_initialization(self):
        runner = VADNonCausalRunner(sample_rate=8000)
        assert runner.sample_rate == 8000
        assert runner.num_bands == 4

    def test_invalid_sample_rate(self):
        with pytest.raises(ValueError):
            VADNonCausalRunner(sample_rate=44100)
        with pytest.raises(TypeError):
            VADNonCausalRunner(sample_rate="16000")  # type: ignore

    def test_empty_audio_contract(self):
        runner = VADNonCausalRunner(sample_rate=16000)
        res = runner.process_audio(np.empty(0, dtype=np.float32), return_diagnostics=True)
        assert isinstance(res, VADResult)
        assert res.segments == []
        assert res.num_frames == 0
        assert res.duration_s == 0.0
        assert res.diagnostics is not None
        assert len(res.diagnostics.frame_scores) == 0
        assert res.diagnostics.noise_floor.shape == (4, 0)

    def test_short_audio_below_warmup(self):
        """Audio shorter than warm-up period (40 frames = 200 ms @ 5ms hop)."""
        sr = 16000
        runner = VADNonCausalRunner(sample_rate=sr)
        short_pcm = np.zeros(int(0.050 * sr), dtype=np.float32)  # 50 ms = 10 frames
        res = runner.process_audio(short_pcm, return_diagnostics=True)
        assert isinstance(res, VADResult)
        assert res.num_frames > 0
        assert res.diagnostics is not None
        assert res.diagnostics.noise_floor.shape == (4, res.num_frames)
        assert res.diagnostics.snr_db.shape == (4, res.num_frames)
        assert res.diagnostics.noise_floor.dtype == np.float32

    def test_invalid_waveform_inputs(self):
        runner = VADNonCausalRunner(sample_rate=16000)
        with pytest.raises(TypeError):
            runner.process_audio(None)  # type: ignore
        with pytest.raises(ValueError):
            runner.process_audio(np.zeros((2, 100), dtype=np.float32))
        with pytest.raises(ValueError):
            runner.process_audio(np.zeros(100, dtype=np.complex64))

    def test_deterministic_execution(self):
        sr = 16000
        audio = make_noise_step_up_audio(sr)
        runner = VADNonCausalRunner(sample_rate=sr)
        res1 = runner.process_audio(audio)
        res2 = runner.process_audio(audio)
        assert res1.num_frames == res2.num_frames
        assert res1.segments == res2.segments


class TestBidirectionalFusionLogic:
    """Verify bidirectional fusion behavior on startup speech and noise transitions."""

    def test_speech_at_audio_start_recovers_early_onset(self):
        """
        When speech is present right at t=0, causal VAD cannot detect it
        during the initial 200 ms warmup window (snr=0, warmup=True).
        Non-causal bidirectional fusion uses reverse noise estimates to unmask
        the speech onset earlier.
        """
        sr = 16000
        tone = make_sine_wave(500.0, 1.0, sr, amplitude=0.4)
        silence = np.zeros(int(1.0 * sr), dtype=np.float32)
        audio = np.concatenate([tone, silence])

        causal_runner = VADOfflineRunner(sample_rate=sr, causal=True)
        noncausal_runner = VADNonCausalRunner(sample_rate=sr)

        res_causal = causal_runner.process_audio(audio)
        res_noncausal = noncausal_runner.process_audio(audio)

        assert len(res_noncausal.segments) >= 1
        # Non-causal onset should be earlier than causal onset
        onset_noncausal = res_noncausal.segments[0].start_time_s
        onset_causal = res_causal.segments[0].start_time_s if res_causal.segments else 999.0

        assert onset_noncausal < onset_causal
        assert onset_noncausal < 0.200  # unmasked inside initial 200ms

    def test_noise_step_up_avoids_freeze_false_alarm(self):
        """
        On abrupt upward noise transition, causal VAD freezes updates and
        triggers false alarms until recover threshold or freeze count expires.
        Non-causal VAD incorporates the reverse noise estimate to raise the
        noise floor proactively.
        """
        sr = 16000
        audio = make_noise_step_up_audio(sr)

        causal_runner = VADOfflineRunner(sample_rate=sr, causal=True)
        noncausal_runner = VADNonCausalRunner(sample_rate=sr)

        res_causal = causal_runner.process_audio(audio)
        res_noncausal = noncausal_runner.process_audio(audio)

        # In noise transition zone [2.0, 4.0s], non-causal should not trigger false alarms
        def speech_duration_in_interval(segments: List[VADSegment], start: float, end: float) -> float:
            dur = 0.0
            for seg in segments:
                overlap_s = max(seg.start_time_s, start)
                overlap_e = min(seg.end_time_s, end)
                if overlap_e > overlap_s:
                    dur += overlap_e - overlap_s
            return dur

        fa_causal = speech_duration_in_interval(res_causal.segments, 2.0, 4.0)
        fa_noncausal = speech_duration_in_interval(res_noncausal.segments, 2.0, 4.0)

        assert fa_noncausal < fa_causal


class TestCausalParityAndRouterIntegration:
    """Verify that causal behavior remains completely intact and router works cleanly."""

    def test_causal_runner_default_is_strictly_causal(self):
        runner = VADOfflineRunner(sample_rate=16000)
        assert runner.causal is True
        assert runner.mode == PipelineMode.OFFLINE

    def test_offline_runner_causal_true_matches_streaming(self):
        sr = 16000
        rng = np.random.RandomState(123)
        audio = rng.normal(0, 0.05, int(1.5 * sr)).astype(np.float32)

        session = VADStreamingSession(sample_rate=sr)
        r_chunk = session.process_chunk(audio)
        r_flush = session.flush()
        expected_segs = r_chunk.segments + r_flush.segments

        runner = VADOfflineRunner(sample_rate=sr, causal=True)
        res = runner.process_audio(audio)

        assert res.segments == expected_segs
        assert res.num_frames == session.total_frames

    def test_offline_runner_causal_false_matches_noncausal_runner(self):
        sr = 16000
        rng = np.random.RandomState(456)
        audio = rng.normal(0, 0.05, int(1.2 * sr)).astype(np.float32)

        runner_offline = VADOfflineRunner(sample_rate=sr, causal=False)
        runner_noncausal = VADNonCausalRunner(sample_rate=sr)

        res1 = runner_offline.process_audio(audio)
        res2 = runner_noncausal.process_audio(audio)

        assert res1.segments == res2.segments
        assert res1.num_frames == res2.num_frames
        assert runner_offline.mode == PipelineMode.OFFLINE_NONCAUSAL

    def test_router_construction(self):
        r_stream = VADPipelineRouter.create(PipelineMode.STREAMING, sample_rate=16000)
        assert isinstance(r_stream, VADStreamingSession)

        r_offline = VADPipelineRouter.create(PipelineMode.OFFLINE, sample_rate=16000)
        assert isinstance(r_offline, VADOfflineRunner)
        assert r_offline.causal is True

        r_noncausal = VADPipelineRouter.create(PipelineMode.OFFLINE_NONCAUSAL, sample_rate=16000)
        assert isinstance(r_noncausal, VADNonCausalRunner)
        assert r_noncausal.mode == PipelineMode.OFFLINE_NONCAUSAL

        # String mode creation
        r_str = VADPipelineRouter.create("offline_noncausal", sample_rate=8000)
        assert isinstance(r_str, VADNonCausalRunner)
        assert r_str.sample_rate == 8000

        # Direct instantiation syntax
        r_direct = VADPipelineRouter("offline_noncausal", sample_rate=16000)
        assert isinstance(r_direct, VADNonCausalRunner)
