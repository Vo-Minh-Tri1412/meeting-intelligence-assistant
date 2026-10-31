from __future__ import annotations

import pytest

from meeting_audio import (
    CandidateBenchmarkMetrics,
    compute_der,
    compute_pareto_objective,
    compute_rtf,
    compute_wer,
    select_pareto_optimal_model,
)


def test_compute_wer_word_level_levenshtein() -> None:
    assert compute_wer("xin chào mọi người", "xin chào mọi người") == pytest.approx(0.0)
    # 1 substitution out of 4 words -> 0.25
    assert compute_wer("xin chào mọi người", "xin chào các người") == pytest.approx(0.25)
    # 1 deletion + 1 substitution out of 4 words -> 0.50
    assert compute_wer("quân nộp báo cáo", "quân nộp bài") == pytest.approx(0.50)
    assert compute_wer("", "") == pytest.approx(0.0)
    assert compute_wer("", "dư") == pytest.approx(1.0)


def test_compute_der_interval_overlap_and_speaker_confusion() -> None:
    ref = [(0, 1_000, "speaker-01"), (1_000, 2_000, "speaker-02")]
    assert compute_der(ref, ref) == pytest.approx(0.0)

    # Second half has wrong speaker -> 1000ms confusion / 2000ms ref = 0.50
    hyp_confused = [(0, 1_000, "speaker-01"), (1_000, 2_000, "speaker-01")]
    assert compute_der(ref, hyp_confused) == pytest.approx(0.50)

    # Missed 500ms in second turn -> 500ms missed / 2000ms ref = 0.25
    hyp_missed = [(0, 1_000, "speaker-01"), (1_000, 1_500, "speaker-02")]
    assert compute_der(ref, hyp_missed) == pytest.approx(0.25)


def test_compute_rtf_and_validation() -> None:
    assert compute_rtf(350.0, 1_000.0) == pytest.approx(0.35)
    with pytest.raises(ValueError, match="audio_duration_ms"):
        compute_rtf(100.0, 0.0)


def test_pareto_objective_and_constrained_model_selection() -> None:
    # Infeasible despite lowest WER+DER (violates RTF < 0.5 and VRAM <= 4096)
    large_gpu = CandidateBenchmarkMetrics(
        model_id="faster-whisper-large-v3+pyannote",
        wer=0.07,
        der=0.10,
        rtf=0.62,
        latency_ms=720.0,
        vram_mb=4_600.0,
    )
    # Feasible and meets Table 8 quality targets (WER < 0.15, DER < 0.20)
    small_gpu = CandidateBenchmarkMetrics(
        model_id="faster-whisper-small+pyannote",
        wer=0.11,
        der=0.14,
        rtf=0.28,
        latency_ms=480.0,
        vram_mb=2_048.0,
    )
    # Feasible CPU fallback with slightly higher WER/DER
    base_cpu = CandidateBenchmarkMetrics(
        model_id="whisper-cpp-base-q5+silero-vad",
        wer=0.14,
        der=0.18,
        rtf=0.41,
        latency_ms=650.0,
        vram_mb=0.0,
    )

    assert not large_gpu.is_feasible
    assert small_gpu.is_feasible and small_gpu.meets_quality_targets
    assert base_cpu.is_feasible and base_cpu.meets_quality_targets

    # Eq (6): 0.11 + 0.14 + 0.1 * (2048 / 4096) = 0.30
    assert compute_pareto_objective(small_gpu, vram_max_mb=4_096.0, lambda_vram=0.1) == pytest.approx(
        0.30
    )

    best = select_pareto_optimal_model(
        [large_gpu, small_gpu, base_cpu],
        vram_max_mb=4_096.0,
        lambda_vram=0.1,
        require_quality_targets=True,
    )
    assert best.model_id == "faster-whisper-small+pyannote"

    with pytest.raises(ValueError, match="feasible"):
        select_pareto_optimal_model([large_gpu])
