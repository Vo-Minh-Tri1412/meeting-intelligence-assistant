"""
examples/api/vad_asr_pipeline_example.py

Demonstration of the complete, continuous Meeting Intelligence Assistant (MIA) pipeline.
Orchestrates:
  - Streaming audio handoff buffer with VAD (Multi-Band Layers 1-4)
  - Track 1: S01 Zipformer 30M Streaming RNN-T (low-latency live preview)
  - Track 2: S02 Zipformer 150M Transducer Offline (authoritative baseline)
  - Track 3: S06B PhoWhisper Small CTranslate2 INT8 (high-accuracy async refinement)
  - Transcript candidate reconciliation and explicit promotion
"""
import os
import sys
import time
from pathlib import Path
from typing import List
import numpy as np

# Ensure repository root is on sys.path
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

if sys.stdout.encoding.lower() != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8")

from ASR.config import CanonicalASRConfig, create_canonical_coordinator
from ASR.coordinator import DualTrackASRCoordinator, TranscriptEvent, TranscriptEventType, UtteranceRecord
from ASR.reconciliation import PromotionResult, ReconciliationDecision


def load_or_synthesize_continuous_audio(sample_rate: int = 16000) -> np.ndarray:
    """
    Construct a realistic 5.5-second meeting audio stream:
    - 0.0s -> 0.8s: Room background silence
    - 0.8s -> 4.3s: Vietnamese spoken utterance
    - 4.3s -> 5.5s: Trailing room silence
    """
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
            speech = np.ascontiguousarray(data, dtype=np.float32)
            print(f"Loaded Vietnamese speech fixture: {sample_path.name} ({len(speech)/sample_rate:.2f}s)")
        except Exception as exc:
            print(f"Notice: Failed to load soundfile fixture ({exc}); using synthetic tone.")
            speech = None
    else:
        speech = None

    if speech is None:
        duration_s = 3.0
        t = np.arange(int(duration_s * sample_rate), dtype=np.float32) / sample_rate
        speech = (0.25 * np.sin(2.0 * np.pi * 320.0 * t)).astype(np.float32)

    # Pad with silence before and after
    pre_silence = np.zeros(int(0.800 * sample_rate), dtype=np.float32)
    post_silence = np.zeros(int(1.200 * sample_rate), dtype=np.float32)
    full_stream = np.concatenate([pre_silence, speech, post_silence])
    return np.ascontiguousarray(full_stream, dtype=np.float32)


def main() -> None:
    print("=" * 72)
    print("Continuous Meeting Intelligence Pipeline — End-to-End API Example")
    print("=" * 72)

    sample_rate = 16000
    chunk_ms = 100.0  # 100 ms streaming ingestion step
    chunk_samples = int(round(chunk_ms * 1e-3 * sample_rate))

    # Event tracking
    events_log: List[TranscriptEvent] = []

    def handle_event(evt: TranscriptEvent) -> None:
        """Callback receiving real-time asynchronous transcript updates."""
        events_log.append(evt)
        etype = evt.event_type

        if etype == TranscriptEventType.PARTIAL_REVISION:
            # Low-latency live preview (Track 1)
            print(f"\r  [Track 1 Preview] Utt {evt.utterance_id}: {evt.text}", end="", flush=True)

        elif etype == TranscriptEventType.STREAMING_FINAL:
            # S01 finalized upon VAD speech endpointing
            print(f"\n  [Track 1 Final]   Utt {evt.utterance_id} @ {evt.timestamp_s:.2f}s: {evt.text}")

        elif etype == TranscriptEventType.OFFLINE_FINAL:
            # S02 authoritative transcript delivered
            print(f"  [Track 2 S02]     Utt {evt.utterance_id} @ {evt.timestamp_s:.2f}s: '{evt.text}'")

        elif etype == TranscriptEventType.REFINEMENT_COMPLETED:
            # S06B async refinement finished
            print(f"  [Track 3 S06B]    Utt {evt.utterance_id} @ {evt.timestamp_s:.2f}s: '{evt.text}'")

        elif etype == TranscriptEventType.TRANSCRIPT_PROMOTED:
            # Revision promoted to authoritative
            print(f"  [PROMOTED]        Utt {evt.utterance_id}: {evt.approval_reason} -> '{evt.text}'")

        elif etype == TranscriptEventType.ERROR:
            print(f"\n  [ERROR]           Utt {evt.utterance_id}: {evt.error}")

    # 1. Instantiate Canonical Coordinator
    print("\nInitializing canonical three-track coordinator...")
    coordinator = create_canonical_coordinator(
        session_id="meeting-demo-session",
        event_listener=handle_event,
        enable_s06b_refinement=True,
    )

    try:
        # 2. Prepare audio stream
        stream_waveform = load_or_synthesize_continuous_audio(sample_rate=sample_rate)
        total_duration = len(stream_waveform) / sample_rate
        total_chunks = len(stream_waveform) // chunk_samples
        print(f"Ingesting {total_duration:.2f}s stream in {total_chunks} chunks ({chunk_ms:.0f} ms each)...\n")

        # 3. Stream audio chunks into coordinator
        start_wall = time.perf_counter()
        for i in range(0, len(stream_waveform), chunk_samples):
            chunk = stream_waveform[i : i + chunk_samples]
            coordinator.feed_audio(chunk)

        # 4. Flush stream at End-of-Audio
        print("\nFlushing coordinator (End-of-Audio)...")
        coordinator.flush()

        # 5. Wait for background S02 offline and S06B refinement jobs
        print("Waiting for S02 offline transcription jobs...")
        s02_done = coordinator.wait_for_offline(timeout=10.0)
        print(f"  S02 offline queue idle: {s02_done}")

        print("Waiting for S06B PhoWhisper refinement jobs...")
        s06b_done = coordinator.wait_for_refinements(timeout=20.0)
        print(f"  S06B refinement queue idle: {s06b_done}")

        elapsed_total = time.perf_counter() - start_wall

        # 6. Inspect utterances and candidate reconciliation
        utterances: List[UtteranceRecord] = coordinator.get_all_utterances()
        print("\n" + "=" * 72)
        print(f"Session Summary: {len(utterances)} Utterance(s) Recorded")
        print("=" * 72)

        for utt in utterances:
            print(f"\nUtterance #{utt.utterance_id} (State: {utt.state.value}):")
            print(f"  Effective Text:    '{utt.effective_text}'")
            print(f"  Total Revisions:   {len(utt.revisions)}")
            for rev in utt.revisions:
                print(f"    - [{rev.source_track}] {rev.revision_id}: '{rev.raw_text}' (promoted={rev.is_promoted})")

            # Inspect reconciliation evaluation
            eval_res = utt.reconciliation_evaluation
            if eval_res is not None:
                print(f"  Reconciliation:    Decision={eval_res.decision.value}")
                print(f"                     Agreement with S01: {eval_res.cross_track_agreement_with_s01}")
                print(f"                     Evaluation Details: {eval_res.details}")
                print(f"                     S06B Normalized:    '{eval_res.s06b_normalized}'")

                # Demonstrate explicit promotion of S06B refinement candidate
                if utt.refinement_state.value == "completed" and utt.effective_revision_id:
                    print("  Executing explicit promotion of S06B refinement candidate...")
                    try:
                        prom_res: PromotionResult = coordinator.promote_refinement(
                            utterance_id=utt.utterance_id,
                            expected_revision_id=utt.effective_revision_id,
                            approval_reason="Approved by developer automated review policy",
                        )
                        print(f"  Promotion Succeeded: Rev '{prom_res.promoted_revision_id}' is now effective.")
                        print(f"  New Effective Text:  '{prom_res.effective_text}'")
                    except Exception as p_err:
                        print(f"  Promotion notice: {p_err}")

        print("-" * 72)
        print(f"Total Stream Ingested: {total_duration:.2f} s")
        print(f"Total Wall Clock Time:  {elapsed_total:.2f} s")
        print(f"Total Events Handled:   {len(events_log)}")
        print("-" * 72)

    finally:
        # 7. Clean teardown and release of native C++ resources
        coordinator.close()
        print("DualTrackASRCoordinator closed successfully.")
        print("=" * 72)


if __name__ == "__main__":
    main()
