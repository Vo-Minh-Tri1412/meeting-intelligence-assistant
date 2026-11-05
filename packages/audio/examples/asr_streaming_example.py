"""
examples/api/asr_streaming_example.py

Demonstration of Track 1 (S01 Zipformer 30M RNN-T) streaming transcription.
Streams audio chunks into SherpaZipformerStreamingSession and displays real-time
incremental text hypotheses followed by finalized recognition.
"""

import sys
import time

import numpy as np

from meeting_audio.paths import project_root

if sys.stdout.encoding.lower() != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8")

from meeting_audio.asr.backends.sherpa_streaming import (  # noqa: E402
    SherpaZipformerStreamingBackend,
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
)


def load_demo_audio(sample_rate: int = 16000) -> np.ndarray:
    """Load the pinned Vietnamese smoke WAV, without synthesizing speech substitutes."""
    from meeting_audio.application.wav_transcription import decode_wav
    path = project_root() / "data/raw/asr/sherpa_demo/test_wavs/0.wav"
    if not path.is_file():
        raise RuntimeError("Run scripts/fetch_audio_artifacts.py first")
    audio = decode_wav(path.read_bytes())
    if audio.sample_rate != sample_rate:
        raise ValueError("This example uses the pinned 16 kHz demo")
    return audio.waveform


def main() -> None:
    print("=" * 65)
    print("Track 1 (S01 Zipformer 30M RNN-T) — Streaming ASR API Example")
    print("=" * 65)

    sample_rate = 16000
    chunk_ms = 100.0  # 100 ms chunk ingestion
    chunk_samples = int(round(chunk_ms * 1e-3 * sample_rate))

    # 1. Load audio fixture
    waveform = load_demo_audio(sample_rate=sample_rate)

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
