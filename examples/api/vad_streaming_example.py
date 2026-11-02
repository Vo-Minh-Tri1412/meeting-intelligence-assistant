"""
examples/api/vad_streaming_example.py

Demonstration of online, streaming Voice Activity Detection (VAD) using VADStreamingSession.
Simulates a live audio stream by feeding 100 ms audio chunks through Layers 1-4.

Execution:
    & "ASR_Benchmark/.venv/Scripts/python.exe" examples/api/vad_streaming_example.py

Audio Requirements:
    Fully self-contained in-memory synthetic audio generated via numpy (no external audio files required).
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

from VAD.pipeline.contracts import VADResult  # noqa: E402
from VAD.pipeline.streaming import VADStreamingSession  # noqa: E402


def generate_synthetic_audio(sample_rate: int = 16000) -> np.ndarray:
    """
    Generate a 4.0-second synthetic audio stream:
    - 0.0s -> 1.0s: Background silence (low-amplitude noise)
    - 1.0s -> 2.5s: Harmonic speech proxy (300 Hz + 600 Hz tones with envelope)
    - 2.5s -> 4.0s: Background silence
    """
    duration_s = 4.0
    total_samples = int(duration_s * sample_rate)
    t = np.linspace(0, duration_s, total_samples, endpoint=False, dtype=np.float32)

    # Ambient noise floor (-45 dB)
    rng = np.random.default_rng(seed=42)
    noise = rng.normal(0, 0.005, size=total_samples).astype(np.float32)

    # Speech proxy burst between 1.0s and 2.5s
    speech = np.zeros(total_samples, dtype=np.float32)
    speech_mask = (t >= 1.0) & (t < 2.5)
    t_speech = t[speech_mask]

    # Multi-harmonic voiced signal with low SFM
    voiced = 0.25 * np.sin(2 * np.pi * 300 * t_speech) + 0.15 * np.sin(2 * np.pi * 600 * t_speech)
    speech[speech_mask] = voiced.astype(np.float32)

    waveform = noise + speech
    return np.clip(waveform, -1.0, 1.0).astype(np.float32)


def main() -> None:
    print("=" * 65)
    print("Multi-Band Adaptive VAD — Streaming API Example")
    print("=" * 65)

    sample_rate = 16000
    chunk_ms = 100.0  # 100 ms chunk step
    chunk_samples = int(round(chunk_ms * 1e-3 * sample_rate))

    # 1. Initialize Streaming Session
    session = VADStreamingSession(sample_rate=sample_rate, debug=True)
    print(f"Initialized VADStreamingSession (SR={session.sample_rate} Hz, Hop={session.hop_seconds*1000:.1f} ms)")

    # 2. Synthesize audio stream
    waveform = generate_synthetic_audio(sample_rate=sample_rate)
    total_chunks = len(waveform) // chunk_samples
    print(f"Generated {len(waveform)/sample_rate:.1f}s synthetic stream ({total_chunks} chunks of {chunk_ms:.0f} ms)\n")

    # 3. Process stream chunk-by-chunk
    print("Streaming chunks into VAD...")
    finalized_segments = []

    for i in range(0, len(waveform), chunk_samples):
        chunk = waveform[i : i + chunk_samples]
        chunk_idx = i // chunk_samples
        res: VADResult = session.process_chunk(chunk)

        if res.segments:
            for seg in res.segments:
                finalized_segments.append(seg)
                print(f"  [Chunk {chunk_idx:02d}] Speech Segment Finalized: [{seg.start_time_s:.3f}s -> {seg.end_time_s:.3f}s] (dur: {seg.duration_s:.3f}s)")

    # 4. Flush at End-of-Stream
    print("\nFlushing remaining STFT buffer and state machine...")
    flush_res: VADResult = session.flush()
    if flush_res.segments:
        for seg in flush_res.segments:
            finalized_segments.append(seg)
            print(f"  [Flush] Tail Segment Finalized: [{seg.start_time_s:.3f}s -> {seg.end_time_s:.3f}s] (dur: {seg.duration_s:.3f}s)")

    # 5. Session summary
    print("\n" + "-" * 65)
    print(f"Stream Duration Processed: {session.total_duration_s:.3f} s ({session.total_samples} samples)")
    print(f"Total STFT Frames:         {session.total_frames}")
    print(f"Total Speech Segments:     {len(finalized_segments)}")
    for idx, seg in enumerate(finalized_segments, start=1):
        print(f"  Segment #{idx}: [{seg.start_time_s:.3f}s -> {seg.end_time_s:.3f}s], duration = {seg.duration_s:.3f}s")
    print("-" * 65)

    # 6. Reset session for reuse
    session.reset()
    print("Session reset successfully. Total samples after reset:", session.total_samples)
    print("=" * 65)


if __name__ == "__main__":
    main()
