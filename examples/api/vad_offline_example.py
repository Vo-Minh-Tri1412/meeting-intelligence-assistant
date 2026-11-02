"""
examples/api/vad_offline_example.py

Demonstration of offline Voice Activity Detection (VAD) processing.
Compares Causal Offline (VADOfflineRunner) vs Non-Causal Offline (VADNonCausalRunner)
using the deterministic factory VADPipelineRouter.
"""
import os
import sys

import numpy as np

# Ensure repository root is on sys.path
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

if sys.stdout.encoding.lower() != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8")

from VAD.pipeline.contracts import PipelineMode, VADResult  # noqa: E402
from VAD.pipeline.router import VADPipelineRouter  # noqa: E402


def generate_speech_with_noise_step(sample_rate: int = 16000) -> np.ndarray:
    """
    Synthesize a 5.0-second waveform containing:
    - 0.0s -> 0.5s: Initial quiet background noise
    - 0.5s -> 1.8s: Utterance 1 (300 Hz tone proxy)
    - 1.8s -> 2.5s: Step-up noise transition (background noise increases by 15 dB)
    - 2.5s -> 4.2s: Utterance 2 (400 Hz tone proxy in elevated noise)
    - 4.2s -> 5.0s: Elevated background noise
    """
    duration_s = 5.0
    total_samples = int(duration_s * sample_rate)
    t = np.linspace(0, duration_s, total_samples, endpoint=False, dtype=np.float32)
    rng = np.random.default_rng(seed=123)

    # Base noise + step-up noise at 2.0s
    noise = rng.normal(0, 0.005, size=total_samples).astype(np.float32)
    step_mask = t >= 2.0
    noise[step_mask] += rng.normal(0, 0.025, size=int(step_mask.sum())).astype(np.float32)

    # Utterance 1: 0.5s -> 1.8s
    u1_mask = (t >= 0.5) & (t < 1.8)
    t_u1 = t[u1_mask]
    u1 = 0.25 * np.sin(2 * np.pi * 300 * t_u1) + 0.15 * np.sin(2 * np.pi * 600 * t_u1)

    # Utterance 2: 2.5s -> 4.2s
    u2_mask = (t >= 2.5) & (t < 4.2)
    t_u2 = t[u2_mask]
    u2 = 0.35 * np.sin(2 * np.pi * 400 * t_u2) + 0.20 * np.sin(2 * np.pi * 800 * t_u2)

    speech = np.zeros(total_samples, dtype=np.float32)
    speech[u1_mask] = u1.astype(np.float32)
    speech[u2_mask] = u2.astype(np.float32)

    return np.clip(noise + speech, -1.0, 1.0).astype(np.float32)


def main() -> None:
    print("=" * 70)
    print("Multi-Band Adaptive VAD — Offline Causal vs Non-Causal API Example")
    print("=" * 70)

    sample_rate = 16000
    waveform = generate_speech_with_noise_step(sample_rate=sample_rate)
    duration_s = len(waveform) / sample_rate
    print(f"Synthesized full audio waveform: {duration_s:.2f} s ({len(waveform)} samples @ {sample_rate} Hz)\n")

    # 1. Instantiate runners using VADPipelineRouter factory
    causal_runner = VADPipelineRouter.create(
        PipelineMode.OFFLINE,
        sample_rate=sample_rate,
        return_diagnostics=True,
    )
    noncausal_runner = VADPipelineRouter.create(
        PipelineMode.OFFLINE_NONCAUSAL,
        sample_rate=sample_rate,
        return_diagnostics=True,
    )

    print(f"Created Causal Runner:     {causal_runner}")
    print(f"Created Non-Causal Runner: {noncausal_runner}\n")

    # 2. Execute Causal Offline Processing (Exact Streaming Parity)
    print("Executing Causal Offline VAD (process_audio)...")
    res_causal: VADResult = causal_runner.process_audio(waveform)
    print(f"  Processed {res_causal.duration_s:.3f}s audio in {res_causal.num_frames} STFT frames")
    print(f"  Detected {len(res_causal.segments)} segment(s):")
    for idx, seg in enumerate(res_causal.segments, start=1):
        print(f"    #{idx}: [{seg.start_time_s:.3f}s -> {seg.end_time_s:.3f}s], duration = {seg.duration_s:.3f}s")

    # 3. Execute Non-Causal Offline Processing (Bidirectional Noise Fusion)
    print("\nExecuting Non-Causal Offline VAD with Bidirectional Fusion...")
    res_noncausal: VADResult = noncausal_runner.process_audio(waveform)
    print(f"  Processed {res_noncausal.duration_s:.3f}s audio in {res_noncausal.num_frames} STFT frames")
    print(f"  Detected {len(res_noncausal.segments)} segment(s):")
    for idx, seg in enumerate(res_noncausal.segments, start=1):
        print(f"    #{idx}: [{seg.start_time_s:.3f}s -> {seg.end_time_s:.3f}s], duration = {seg.duration_s:.3f}s")

    # 4. Inspect Diagnostics
    if res_noncausal.diagnostics is not None:
        diag = res_noncausal.diagnostics
        print("\nDiagnostics Breakdown (Non-Causal Mode):")
        print(f"  Frame Scores Shape: {diag.frame_scores.shape} (Mean Score = {diag.frame_scores.mean():.3f})")
        print(f"  Speech Mask Active Frames: {diag.speech_mask.sum()} / {diag.num_frames}")
        if diag.noise_floor is not None:
            print(f"  Fused Noise Floor Shape: {diag.noise_floor.shape} [Bands x Frames]")

    print("\n" + "=" * 70)
    print("Offline VAD comparison completed successfully.")
    print("=" * 70)


if __name__ == "__main__":
    main()
