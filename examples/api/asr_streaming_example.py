"""
examples/api/asr_streaming_example.py

Demonstration of Track 1 (S01 Zipformer 30M RNN-T) streaming transcription.
Streams audio chunks into SherpaZipformerStreamingSession and displays real-time
incremental text hypotheses followed by finalized recognition.
"""
import os
import sys
import time
from pathlib import Path
import numpy as np

# Ensure repository root is on sys.path
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

if sys.stdout.encoding.lower() != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8")

from ASR.backends.sherpa_streaming import (
    SherpaZipformerStreamingBackend,
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
)


def load_or_synthesize_audio(sample_rate: int = 16000) -> np.ndarray:
    """Load a real speech sample from test_data if available, otherwise synthesize a tone burst."""
    sample_path = Path(_ROOT) / "test_data" / "mp3" / "FPTOpenSpeechData_Set001_V0.1_000004.mp3"
    if sample_path.is_file():
        try:
            import soundfile as sf
            from scipy.signal import resample_poly

            data, sr = sf.read(str(sample_path), dtype="float32")
            if data.ndim > 1:
                data = data.mean(axis=1)
            if sr != sample_rate:
                # E.g. 48000 -> 16000 (down=3, up=1)
                data = resample_poly(data, up=sample_rate, down=sr).astype(np.float32)
            peak = float(np.max(np.abs(data))) if data.size > 0 else 0.0
            if peak > 1.0:
                data = data / peak
            print(f"Loaded real Vietnamese audio: {sample_path.name} ({len(data)/sample_rate:.2f}s)")
            return np.ascontiguousarray(data, dtype=np.float32)
        except Exception as exc:
            print(f"Notice: Failed to load soundfile fixture ({exc}); falling back to synthetic audio.")

    # Fallback synthetic tone
    duration_s = 3.0
    t = np.arange(int(duration_s * sample_rate), dtype=np.float32) / sample_rate
    print("Synthesizing fallback test audio (3.0s tone burst)...")
    return (0.2 * np.sin(2.0 * np.pi * 300.0 * t)).astype(np.float32)


def main() -> None:
    print("=" * 65)
    print("Track 1 (S01 Zipformer 30M RNN-T) — Streaming ASR API Example")
    print("=" * 65)

    sample_rate = 16000
    chunk_ms = 100.0  # 100 ms chunk ingestion
    chunk_samples = int(round(chunk_ms * 1e-3 * sample_rate))

    # 1. Load audio fixture
    waveform = load_or_synthesize_audio(sample_rate=sample_rate)
    total_chunks = len(waveform) // chunk_samples

    # 2. Configure and instantiate S01 Streaming Backend
    config = StreamingASRConfig(
        profile=StreamingChunkProfile.CHUNK32,  # Chunk 32 (320 ms temporal context)
        num_threads=1,                          # Single CPU thread for streaming
        blank_penalty=0.0,
    )

    print("\nInitializing SherpaZipformerStreamingBackend...")
    with SherpaZipformerStreamingBackend(config) as backend:
        print(f"Backend Name: {backend.backend_name}")
        print(f"Model Profile: {backend.profile.name} (chunk: {backend.profile_spec.nominal_chunk_ms:.0f} ms)")
        print(f"Weight Precision: {backend.artifact_metadata.weight_precision}")

        # 3. Create isolated streaming session
        with backend.create_session(session_id="stream-demo-session", sample_rate=sample_rate) as session:
            print(f"Created Session '{session.session_id}' (Target SR={session.sample_rate} Hz)\n")
            print("Streaming audio chunks (simulating real-time pace)...")

            last_printed = ""
            start_wall = time.perf_counter()

            for i in range(0, len(waveform), chunk_samples):
                chunk = waveform[i : i + chunk_samples]
                partial: StreamingASRPartialResult = session.accept_audio_chunk(
                    chunk, first_sample_index=i
                )

                if partial.text and partial.text != last_printed:
                    last_printed = partial.text
                    print(f"\r  [Live Preview] {partial.text}", end="", flush=True)

            # 4. Finalize the stream
            final_res: StreamingASRFinalResult = session.finalize()
            elapsed_wall = time.perf_counter() - start_wall

            print(f"\n\n[Final Transcript]: {final_res.text}")
            print("-" * 65)
            print(f"Audio Duration:     {session.processed_duration_s:.3f} s ({session.total_source_samples} samples)")
            print(f"Decoding Steps:     {session.decode_step_count}")
            print(f"Wall Clock Time:    {elapsed_wall:.3f} s")
            rtf = elapsed_wall / session.processed_duration_s if session.processed_duration_s > 0 else 0.0
            print(f"Processing Speed:   {rtf:.3f}x RTF")
            print("-" * 65)

    print("Backend resources cleaned up successfully.")
    print("=" * 65)


if __name__ == "__main__":
    main()
