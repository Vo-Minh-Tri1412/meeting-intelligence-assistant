"""
examples/api/asr_offline_example.py

Demonstration of Track 2 (S02 Zipformer 150M Transducer) offline transcription.
Shows how ASRTranscriptionService processes SpeechSegmentAudio contracts and uses
ASRResultProjector to project crop-relative word timestamps onto the absolute meeting timeline.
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

from ASR.backends.sherpa_offline import (  # noqa: E402
    SherpaOfflineConfig,
    SherpaZipformerOfflineBackend,
)
from ASR.projector import ASRResultProjector  # noqa: E402
from ASR.service import ASRTranscriptionService  # noqa: E402
from VAD.pipeline.asr_contracts import (  # noqa: E402
    SpeechSegmentAudio,
    make_speech_segment_audio,
)
from VAD.pipeline.contracts import VADSegment  # noqa: E402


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
                data = resample_poly(data, up=sample_rate, down=sr).astype(np.float32)
            peak = float(np.max(np.abs(data))) if data.size > 0 else 0.0
            if peak > 1.0:
                data = data / peak
            print(f"Loaded real Vietnamese audio: {sample_path.name} ({len(data)/sample_rate:.2f}s)")
            return np.ascontiguousarray(data, dtype=np.float32)
        except Exception as exc:
            print(f"Notice: Failed to load soundfile fixture ({exc}); falling back to synthetic audio.")

    # Fallback synthetic tone
    duration_s = 2.5
    t = np.arange(int(duration_s * sample_rate), dtype=np.float32) / sample_rate
    print("Synthesizing fallback test audio (2.5s tone burst)...")
    return (0.25 * np.sin(2.0 * np.pi * 350.0 * t)).astype(np.float32)


def main() -> None:
    print("=" * 70)
    print("Track 2 (S02 Zipformer 150M Transducer) — Offline ASR API Example")
    print("=" * 70)

    sample_rate = 16000

    # 1. Simulate a meeting audio session (6.0 seconds total)
    # Speech begins at t = 1.500s on the meeting clock
    speech_data = load_or_synthesize_audio(sample_rate=sample_rate)
    speech_duration = len(speech_data) / sample_rate

    session_duration_s = 6.0
    session_waveform = np.zeros(int(session_duration_s * sample_rate), dtype=np.float32)
    speech_start_sample = int(1.500 * sample_rate)
    session_waveform[speech_start_sample : speech_start_sample + len(speech_data)] = speech_data

    # 2. Construct VADSegment representing the detected speech interval
    vad_segment = VADSegment(
        start_time_s=1.500,
        end_time_s=1.500 + speech_duration,
    )
    print(f"\nVAD Speech Interval: [{vad_segment.start_time_s:.3f}s -> {vad_segment.end_time_s:.3f}s] (dur: {vad_segment.duration_s:.3f}s)")

    # 3. Create SpeechSegmentAudio contract with 80 ms pre-roll and post-roll padding
    segment_audio: SpeechSegmentAudio = make_speech_segment_audio(
        waveform=session_waveform,
        sample_rate=sample_rate,
        segment=vad_segment,
        segment_id=1,
        pre_roll_ms=80.0,
        post_roll_ms=80.0,
    )

    print("Handoff Audio Contract Created (SpeechSegmentAudio):")
    print(f"  Crop Bounds (Samples): [{segment_audio.crop_start_sample} -> {segment_audio.crop_end_sample})")
    print(f"  Crop Bounds (Seconds): [{segment_audio.crop_start_time_s:.3f}s -> {segment_audio.crop_end_time_s:.3f}s]")
    print(f"  Cropped Waveform:      {len(segment_audio.waveform)} samples ({segment_audio.duration_s:.3f}s)")

    # 4. Instantiate S02 Offline Transducer Backend & Service
    config = SherpaOfflineConfig(
        model_variant="S02_OFF_INT8_T4",
        num_threads=2,
        blank_penalty=0.0,
    )

    print("\nInitializing SherpaZipformerOfflineBackend (Zipformer 150M INT8)...")
    with SherpaZipformerOfflineBackend(config) as backend:
        print(f"Backend Name: {backend.backend_name}")

        projector = ASRResultProjector()
        service = ASRTranscriptionService(backend=backend, projector=projector)

        # 5. Process segment (transcription + timeline projection)
        print("\nTranscribing segment and projecting timestamps...")
        start_time = time.perf_counter()
        raw_result, projected_result = service.process_segment(segment_audio)
        inference_time = time.perf_counter() - start_time

        # 6. Display results
        print("\n" + "-" * 70)
        print(f"Authoritative Text: '{projected_result.text}'")
        print(f"Inference Time:     {inference_time:.3f} s")
        print(f"Real-Time Factor:   {inference_time / segment_audio.duration_s:.3f}x RTF")
        print(f"Inference Call Count: {backend.inference_call_count}")

        print("\nTimeline Projection Verification:")
        print(f"  Session Origin (Crop Start): {segment_audio.crop_start_time_s:.3f} s")
        print(f"  Speech Interval:             [{projected_result.speech_start_time_s:.3f}s -> {projected_result.speech_end_time_s:.3f}s]")
        print(f"  Crop Bounds on Timeline:     [{projected_result.crop_start_time_s:.3f}s -> {projected_result.crop_end_time_s:.3f}s]")

        if projected_result.words:
            print("\nWord-Level Projected Timestamps:")
            for idx, word in enumerate(projected_result.words, start=1):
                raw_word = raw_result.words[idx - 1]
                print(
                    f"  #{idx:02d} '{word.text:<10}': "
                    f"Relative [{raw_word.start_s:5.2f}s -> {raw_word.end_s:5.2f}s]  ===>  "
                    f"Projected [{word.start_s:5.2f}s -> {word.end_s:5.2f}s]"
                )
        print("-" * 70)

    print("Offline ASR processing completed and resources released.")
    print("=" * 70)


if __name__ == "__main__":
    main()
