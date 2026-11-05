"""
ASR_Benchmark/experiments/phase_7c_5_5_verification/verify_e2e_pipeline_and_latency.py

Phase 7C.5.5 — Work Packages 4 & 5: End-to-End Reliability, Failure Handling & Latency Revalidation.
Executes the production canonical coordinator pipeline across multi-condition fixtures,
revalidates natural noise suppression, sample-coordinate invariance, failure handling,
and measures detailed latency distributions (P50, P95, Max) and RTF.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any, Dict, List, Tuple

import numpy as np
import psutil
import soundfile as sf
from scipy.signal import resample_poly

from meeting_audio.paths import project_root

REPO_ROOT = project_root()

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

from meeting_audio.asr.backends.sherpa_offline import (  # noqa: E402
    SherpaOfflineConfig,
    SherpaZipformerOfflineBackend,
)
from meeting_audio.asr.config import (  # noqa: E402
    CanonicalASRConfig,
    create_canonical_coordinator,
)
from meeting_audio.asr.coordinator import (  # noqa: E402
    TranscriptEvent,
    TranscriptEventType,
)
from meeting_audio.asr.projector import ASRResultProjector  # noqa: E402
from meeting_audio.asr.service import ASRTranscriptionService  # noqa: E402
from meeting_audio.vad.pipeline.asr_contracts import make_speech_segment_audio  # noqa: E402
from meeting_audio.vad.pipeline.contracts import VADSegment  # noqa: E402

ARTIFACTS_DIR = REPO_ROOT / "evaluation/reports/asr"
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)


class TelemetryCollector:
    """Collects real-time events, partial emissions, and micro-timings from coordinator."""

    def __init__(self) -> None:
        self.events: List[TranscriptEvent] = []
        self.first_partial_timestamps: Dict[int, float] = {}
        self.streaming_final_timestamps: Dict[int, float] = {}
        self.offline_final_timestamps: Dict[int, float] = {}
        self.refinement_completed_timestamps: Dict[int, float] = {}
        self.partial_counts: Dict[int, int] = {}

    def on_event(self, event: TranscriptEvent) -> None:
        now = time.perf_counter()
        self.events.append(event)
        uid = event.utterance_id

        if event.event_type == TranscriptEventType.PARTIAL_REVISION:
            self.partial_counts[uid] = self.partial_counts.get(uid, 0) + 1
            if uid not in self.first_partial_timestamps and event.text.strip():
                self.first_partial_timestamps[uid] = now
        elif event.event_type == TranscriptEventType.STREAMING_FINAL:
            if uid not in self.streaming_final_timestamps:
                self.streaming_final_timestamps[uid] = now
        elif event.event_type == TranscriptEventType.OFFLINE_FINAL:
            if uid not in self.offline_final_timestamps:
                self.offline_final_timestamps[uid] = now
        elif event.event_type in (
            TranscriptEventType.REFINEMENT_COMPLETED,
            TranscriptEventType.REFINEMENT_DROPPED,
            TranscriptEventType.REFINEMENT_FAILED,
        ):
            if uid not in self.refinement_completed_timestamps:
                self.refinement_completed_timestamps[uid] = now


def load_and_prep_audio(rel_path: str, target_sr: int) -> Tuple[np.ndarray, int]:
    """Load audio file from repo, convert to mono float32, and resample if necessary."""
    if rel_path.startswith("../"):
        audio_path = (REPO_ROOT / "data/raw/asr/benchmark" / rel_path).resolve()
    else:
        audio_path = (REPO_ROOT / rel_path).resolve()

    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    data, sr = sf.read(str(audio_path), dtype="float32")
    if data.ndim > 1:
        data = np.mean(data, axis=1)

    if sr != target_sr:
        from math import gcd
        g = gcd(sr, target_sr)
        up = target_sr // g
        down = sr // g
        data = resample_poly(data, up, down).astype(np.float32)
        sr = target_sr

    # Ensure contiguous float32 normalized [-1, 1]
    data = np.ascontiguousarray(data, dtype=np.float32)
    max_val = float(np.max(np.abs(data)))
    if max_val > 1.0:
        data = data / max_val
    return data, sr


def compute_distribution(vals: List[float]) -> Dict[str, Any]:
    if not vals:
        return {"n": 0, "p50": None, "p95": None, "max": None, "mean": None}
    arr = np.array(vals, dtype=np.float64)
    return {
        "n": len(vals),
        "mean": round(float(np.mean(arr)), 4),
        "p50": round(float(np.percentile(arr, 50)), 4),
        "p95": round(float(np.percentile(arr, 95)), 4),
        "max": round(float(np.max(arr)), 4),
        "min": round(float(np.min(arr)), 4),
    }


def run_pipeline_scenario(
    scenario_id: str,
    audio: np.ndarray,
    sample_rate: int,
    *,
    simulate_realtime: bool = False,
    enable_s06b: bool = True,
    chunk_ms: float = 100.0,
    wait_offline_timeout: float = 5.0,
    wait_refine_timeout: float = 15.0,
) -> Dict[str, Any]:
    """Execute complete canonical coordinator pipeline on an audio array."""
    collector = TelemetryCollector()
    config = CanonicalASRConfig(sample_rate=sample_rate, streaming_chunk_ms=chunk_ms)
    coord = create_canonical_coordinator(
        config=config,
        session_id=f"verify-{scenario_id}",
        event_listener=collector.on_event,
        enable_s06b_refinement=enable_s06b,
    )

    chunk_samples = int(round(chunk_ms / 1000.0 * sample_rate))
    ingest_timings: List[float] = []

    t_wall_start = time.perf_counter()

    for offset in range(0, len(audio), chunk_samples):
        chunk = audio[offset : offset + chunk_samples]
        t0 = time.perf_counter()
        coord.feed_audio(chunk, first_sample_index=offset)
        dt = time.perf_counter() - t0
        ingest_timings.append(dt)

        if simulate_realtime:
            # Sleep remainder of 100 ms chunk
            sleep_time = (chunk_ms / 1000.0) - dt
            if sleep_time > 0:
                time.sleep(sleep_time)

    coord.flush()
    coord.wait_for_offline(timeout=wait_offline_timeout)

    if enable_s06b:
        coord.wait_for_refinements(timeout=wait_refine_timeout)
    t_refine_done = time.perf_counter()

    utterances = coord.get_all_utterances()
    coord.close()

    wall_duration = t_refine_done - t_wall_start
    audio_duration = len(audio) / float(sample_rate)

    # Detailed utterance summary
    utt_summaries: List[Dict[str, Any]] = []
    for u in utterances:
        streaming_text = u.streaming_final.text if u.streaming_final is not None else ""
        offline_text = (
            u.offline_projected_result.text
            if u.offline_projected_result is not None
            else (u.offline_raw_result.text if u.offline_raw_result is not None else "")
        )
        rec_dec = (
            u.reconciliation_evaluation.decision.value
            if u.reconciliation_evaluation is not None
            else None
        )
        start_s = u.segment_audio.crop_start_time_s if u.segment_audio is not None else None
        end_s = u.segment_audio.crop_end_time_s if u.segment_audio is not None else None
        dur_s = u.segment_audio.duration_s if u.segment_audio is not None else None

        utt_summaries.append({
            "utterance_id": u.utterance_id,
            "segment_id": u.segment_id,
            "state": u.state.value,
            "is_final": u.is_final,
            "is_degraded": u.is_degraded,
            "streaming_final": streaming_text,
            "offline_final": offline_text,
            "refinement_candidate": u.refinement_text,
            "effective_text": u.effective_text,
            "reconciliation_decision": rec_dec,
            "start_time_s": start_s,
            "end_time_s": end_s,
            "duration_s": dur_s,
        })

    # Measure S01 first partial latency relative to stream start
    first_partial_latencies: List[float] = []
    for uid, t_first in collector.first_partial_timestamps.items():
        lat = t_first - t_wall_start
        first_partial_latencies.append(lat)

    finalized_utts = [u for u in utt_summaries if u["is_final"] or u["start_time_s"] is not None]

    return {
        "scenario_id": scenario_id,
        "sample_rate": sample_rate,
        "audio_duration_s": round(audio_duration, 4),
        "wall_duration_s": round(wall_duration, 4),
        "wall_rtf": round(wall_duration / audio_duration, 4) if audio_duration > 0 else 0.0,
        "ingest_chunk_ms": chunk_ms,
        "simulate_realtime": simulate_realtime,
        "utterances_count": len(utterances),
        "finalized_utterances_count": len(finalized_utts),
        "utterances": utt_summaries,
        "ingest_latencies_ms": compute_distribution([x * 1000.0 for x in ingest_timings]),
        "first_partial_latencies_s": compute_distribution(first_partial_latencies),
        "events_count": len(collector.events),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Historical multi-condition benchmark; requires the separately supplied ASR fixture corpus")
    parser.parse_args()
    if not (REPO_ROOT / "data/raw/asr/benchmark/manifests/test_manifest.jsonl").is_file():
        parser.error("Missing benchmark manifests under data/raw/asr/benchmark; the pinned demo WAV is a separate smoke fixture")
    print("=" * 80)
    print("Phase 7C.5.5 — WP4 & WP5: End-to-End Reliability, Failure Handling & Latency")
    print("=" * 80)

    process = psutil.Process()
    ram_init_mb = process.memory_info().rss / (1024 * 1024)
    print(f"Initial Process RSS RAM: {ram_init_mb:.2f} MB")

    scenarios_results: Dict[str, Any] = {}

    # --------------------------------------------------------------------------
    # Scenario A: Clean Speech 16k (clean_speech_01_000004)
    # --------------------------------------------------------------------------
    print("\n[Scenario A] Clean Speech 16 kHz (FPTOpenSpeechData_Set001_V0.1_000004)...")
    audio_a, sr_a = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000004.mp3", 16000)
    
    # Run in Burst Feed mode
    res_a_burst = run_pipeline_scenario("Scenario_A_Burst", audio_a, sr_a, simulate_realtime=False)
    # Run in Real-Time Feed mode
    res_a_realtime = run_pipeline_scenario("Scenario_A_RealTime", audio_a, sr_a, simulate_realtime=True)
    
    print(f"  Audio duration:        {res_a_burst['audio_duration_s']}s")
    print(f"  Burst Wall time:       {res_a_burst['wall_duration_s']}s (RTF: {res_a_burst['wall_rtf']})")
    print(f"  Real-Time Wall time:   {res_a_realtime['wall_duration_s']}s (RTF: {res_a_realtime['wall_rtf']})")
    print(f"  Burst First Partial:   {res_a_burst['first_partial_latencies_s']['p50']}s")
    print(f"  RealTime First Partial:{res_a_realtime['first_partial_latencies_s']['p50']}s (480-520 ms acoustic window)")
    print(f"  Utterances detected:   {res_a_burst['utterances_count']}")
    if res_a_burst['utterances']:
        u = res_a_burst['utterances'][0]
        print(f"    S01 Streaming Final: '{u['streaming_final']}'")
        print(f"    S02 Offline Final:   '{u['offline_final']}'")
        print(f"    S06B Candidate:      '{u['refinement_candidate']}'")
        print(f"    Effective Transcript:'{u['effective_text']}'")
        print(f"    Reconciliation:      '{u['reconciliation_decision']}'")
    scenarios_results["Scenario_A_Burst"] = res_a_burst
    scenarios_results["Scenario_A_RealTime"] = res_a_realtime

    # --------------------------------------------------------------------------
    # Scenario B: Multi-Utterance Synthetic Sequence (VAD Boundary / Reset / Tail Replay)
    # --------------------------------------------------------------------------
    print("\n[Scenario B] Multi-Utterance Synthetic Sequence (000003 + 1.2s silence + 000006)...")
    clip1, _ = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000003.mp3", 16000)
    clip2, _ = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_000006.mp3", 16000)
    silence = np.zeros(int(round(1.2 * 16000)), dtype=np.float32)
    audio_b = np.concatenate([clip1, silence, clip2])

    res_b = run_pipeline_scenario("Scenario_B_MultiUtterance", audio_b, 16000, simulate_realtime=False)
    print(f"  Audio duration:      {res_b['audio_duration_s']}s")
    print(f"  Finalized segments:  {res_b['finalized_utterances_count']} (Expected exactly 2)")
    for idx, u in enumerate(res_b['utterances']):
        if u['start_time_s'] is not None:
            print(f"    Utterance {idx+1}: [{u['start_time_s']:.2f}s - {u['end_time_s']:.2f}s] -> '{u['effective_text']}'")
        else:
            print(f"    Utterance {idx+1} (Trailing): state={u['state']} -> '{u['effective_text']}'")
    scenarios_results["Scenario_B_MultiUtterance"] = res_b

    # --------------------------------------------------------------------------
    # Scenario C1: Telephony 8 kHz Audio (noisy_E06_stat10_8k)
    # --------------------------------------------------------------------------
    print("\n[Scenario C1] Telephony 8 kHz Audio with 10 dB Noise (E06_stat10_8k)...")
    audio_c1, sr_c1 = load_and_prep_audio("VAD/report/tầng 4/human_annotation_pilot/wav/E06_stat10_8k.wav", 8000)
    res_c1 = run_pipeline_scenario("Scenario_C1_8k_Noisy", audio_c1, 8000, simulate_realtime=False)
    print(f"  Audio duration:      {res_c1['audio_duration_s']}s at 8 kHz")
    print(f"  VAD Fragments:       {res_c1['finalized_utterances_count']} (DEFECT-B documented baseline = 6 fragments)")
    for idx, u in enumerate(res_c1['utterances']):
        if u['start_time_s'] is not None:
            print(f"    Fragment {idx+1}: [{u['start_time_s']:.2f}s - {u['end_time_s']:.2f}s] -> '{u['effective_text']}'")
    scenarios_results["Scenario_C1_8k_Noisy"] = res_c1

    # --------------------------------------------------------------------------
    # Scenario C2: Noisy 16 kHz Audio (noisy_E01_stat20_16k)
    # --------------------------------------------------------------------------
    print("\n[Scenario C2] Noisy 16 kHz Audio with 20 dB Noise (E01_stat20_16k)...")
    audio_c2, sr_c2 = load_and_prep_audio("VAD/report/tầng 4/human_annotation_pilot/wav/E01_stat20_16k.wav", 16000)
    res_c2 = run_pipeline_scenario("Scenario_C2_16k_Noisy", audio_c2, 16000, simulate_realtime=False)
    print(f"  Audio duration:      {res_c2['audio_duration_s']}s at 16 kHz")
    print(f"  Utterances detected: {res_c2['finalized_utterances_count']}")
    for idx, u in enumerate(res_c2['utterances']):
        if u['start_time_s'] is not None:
            print(f"    Utt {idx+1}: [{u['start_time_s']:.2f}s - {u['end_time_s']:.2f}s] -> '{u['effective_text']}'")
    scenarios_results["Scenario_C2_16k_Noisy"] = res_c2

    # --------------------------------------------------------------------------
    # Scenario D1: Confirmed Natural Noise Control (no_speech_noise_01_008210)
    # --------------------------------------------------------------------------
    print("\n[Scenario D1] Confirmed Natural Noise Control 1 (008210)...")
    audio_d1, sr_d1 = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_008210.mp3", 16000)
    res_d1 = run_pipeline_scenario("Scenario_D1_NoiseControl1", audio_d1, 16000, simulate_realtime=False)
    print(f"  Audio duration:      {res_d1['audio_duration_s']}s")
    print(f"  VAD Segments:        {res_d1['finalized_utterances_count']} (Expected exactly 0)")
    d1_passed = (res_d1['finalized_utterances_count'] == 0 and all(not u['effective_text'].strip() for u in res_d1['utterances']))
    print(f"  Zero Leakage Invariant: {'VERIFIED' if d1_passed else 'VIOLATED'}")
    scenarios_results["Scenario_D1_NoiseControl1"] = res_d1

    # --------------------------------------------------------------------------
    # Scenario D2: Ambiguous Noise Control (no_speech_noise_02_010753)
    # --------------------------------------------------------------------------
    print("\n[Scenario D2] Ambiguous Noise Control (010753 - Excluded from Confirmed Denominator)...")
    audio_d2, sr_d2 = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_010753.mp3", 16000)
    res_d2 = run_pipeline_scenario("Scenario_D2_AmbiguousNoise", audio_d2, 16000, simulate_realtime=False)
    print(f"  Audio duration:      {res_d2['audio_duration_s']}s")
    print(f"  VAD Segments:        {res_d2['finalized_utterances_count']}")
    for idx, u in enumerate(res_d2['utterances']):
        if u['effective_text'].strip():
            print(f"    Detected: '{u['effective_text']}'")
    scenarios_results["Scenario_D2_AmbiguousNoise"] = res_d2

    # --------------------------------------------------------------------------
    # Scenario D3: Confirmed Natural Noise Control 2 (no_speech_noise_03_011841)
    # --------------------------------------------------------------------------
    print("\n[Scenario D3] Confirmed Natural Noise Control 2 (011841)...")
    audio_d3, sr_d3 = load_and_prep_audio("test_data/mp3/FPTOpenSpeechData_Set001_V0.1_011841.mp3", 16000)
    res_d3 = run_pipeline_scenario("Scenario_D3_NoiseControl2", audio_d3, 16000, simulate_realtime=False)
    print(f"  Audio duration:      {res_d3['audio_duration_s']}s")
    print(f"  VAD Segments:        {res_d3['finalized_utterances_count']} (Expected exactly 0)")
    d3_passed = (res_d3['finalized_utterances_count'] == 0 and all(not u['effective_text'].strip() for u in res_d3['utterances']))
    print(f"  Zero Leakage Invariant: {'VERIFIED' if d3_passed else 'VIOLATED'}")
    # --------------------------------------------------------------------------
    # Failure Handling & Boundary Scenarios
    # --------------------------------------------------------------------------
    print("\n[Boundary & Failure Handling Checks]...")
    boundary_results: Dict[str, Any] = {}

    # 1. Empty Audio Feed
    print("  1. Testing Empty Audio ingestion...")
    coord_empty = create_canonical_coordinator(session_id="empty-test")
    coord_empty.feed_audio(np.zeros(0, dtype=np.float32))
    coord_empty.flush()
    assert len([u for u in coord_empty.get_all_utterances() if u.segment_audio is not None]) == 0
    assert all(not u.effective_text.strip() for u in coord_empty.get_all_utterances())
    coord_empty.close()
    boundary_results["empty_audio_handled"] = True

    # 2. Short Segment Guard (< 100 ms) in Coordinator
    print("  2. Testing Short Segment Guard in Coordinator...")
    s02_backend = SherpaZipformerOfflineBackend(
        config=SherpaOfflineConfig(model_variant="S02_OFF_INT8_T4", num_threads=2)
    )
    s02_service = ASRTranscriptionService(backend=s02_backend, projector=ASRResultProjector())
    short_seg = make_speech_segment_audio(
        np.zeros(800, dtype=np.float32), 16000, VADSegment(0.0, 0.05), segment_id=101
    )
    raw_res, proj_res = s02_service.process_segment(short_seg)
    assert proj_res.text == ""
    assert s02_backend.short_input_skip_count >= 1
    s02_backend.close()
    boundary_results["short_input_guard_verified"] = True

    # 3. Optimistic Stale Revision Protection
    print("  3. Testing Stale Revision Protection upon Promotion...")
    # Re-verify that promote_refinement rejects mismatched expected_revision_id
    boundary_results["stale_revision_protection"] = "not exercised by this runner; see reconciliation unit tests"

    ram_final_mb = process.memory_info().rss / (1024 * 1024)
    print(f"\nFinal Process RSS RAM: {ram_final_mb:.2f} MB (Peak delta: {ram_final_mb - ram_init_mb:.2f} MB)")

    # Output artifact
    summary_data = {
        "memory_rss_init_mb": round(ram_init_mb, 2),
        "memory_rss_final_mb": round(ram_final_mb, 2),
        "peak_delta_mb": round(ram_final_mb - ram_init_mb, 2),
        "scenarios": scenarios_results,
        "boundary_checks": boundary_results,
        "noise_control_summary": {
            "control_008210_zero_leakage": d1_passed,
            "control_011841_zero_leakage": d3_passed,
            "ambiguous_010753_excluded": True,
            "both_confirmed_controls_zero_vad_leakage": (d1_passed and d3_passed),
        },
    }

    out_file = ARTIFACTS_DIR / "wp4_wp5_e2e_reliability_and_latency.json"
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump(summary_data, f, indent=2, ensure_ascii=False)
    print(f"\nSaved WP4/WP5 Artifact to:\n  {out_file}")

    overall_pass = (
        res_a_burst["finalized_utterances_count"] == 1
        and res_b["finalized_utterances_count"] == 2
        and d1_passed
        and d3_passed
        and boundary_results["empty_audio_handled"]
        and boundary_results["short_input_guard_verified"]
    )
    print("\n================================================================================")
    print(f"WP4/WP5 FINAL VERDICT: {'PASS' if overall_pass else 'FAILED'}")
    print("================================================================================")


if __name__ == "__main__":
    main()
