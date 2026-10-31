"""Pareto Benchmark & Model Selection Evaluator (Section 2.7, Equations 6-7, Table 8).

Implements empirical evaluation metrics (WER, DER, RTF) and constrained
multi-objective Pareto selection for candidate ASR + Diarization model pairs.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass


def compute_wer(reference: str, hypothesis: str) -> float:
    """Compute Word Error Rate (WER) via word-level Levenshtein dynamic programming."""
    ref_words = reference.strip().lower().split()
    hyp_words = hypothesis.strip().lower().split()

    if not ref_words:
        return 0.0 if not hyp_words else 1.0

    n = len(ref_words)
    m = len(hyp_words)
    dp = list(range(m + 1))

    for i in range(1, n + 1):
        prev_diag = dp[0]
        dp[0] = i
        for j in range(1, m + 1):
            temp = dp[j]
            cost = 0 if ref_words[i - 1] == hyp_words[j - 1] else 1
            dp[j] = min(
                dp[j] + 1,       # deletion
                dp[j - 1] + 1,   # insertion
                prev_diag + cost,  # substitution / match
            )
            prev_diag = temp

    return float(dp[m]) / float(n)


def compute_der(
    reference_turns: Sequence[tuple[int, int, str]],
    hypothesis_turns: Sequence[tuple[int, int, str]],
) -> float:
    """Compute time-weighted Diarization Error Rate (DER) over millisecond intervals."""
    if not reference_turns:
        return 0.0 if not hypothesis_turns else 1.0

    total_ref_ms = sum(max(0, end - start) for start, end, _ in reference_turns)
    if total_ref_ms <= 0:
        return 0.0

    boundaries: set[int] = set()
    for start, end, _ in reference_turns:
        if end > start:
            boundaries.add(start)
            boundaries.add(end)
    for start, end, _ in hypothesis_turns:
        if end > start:
            boundaries.add(start)
            boundaries.add(end)

    sorted_pts = sorted(boundaries)
    error_ms = 0

    for k in range(len(sorted_pts) - 1):
        t0, t1 = sorted_pts[k], sorted_pts[k + 1]
        dur = t1 - t0
        if dur <= 0:
            continue

        ref_spk = next(
            (spk for s, e, spk in reference_turns if s <= t0 and e >= t1),
            None,
        )
        hyp_spk = next(
            (spk for s, e, spk in hypothesis_turns if s <= t0 and e >= t1),
            None,
        )

        if ref_spk is not None and hyp_spk is None:
            error_ms += dur  # missed speech
        elif ref_spk is None and hyp_spk is not None:
            error_ms += dur  # false alarm
        elif ref_spk is not None and hyp_spk is not None and ref_spk != hyp_spk:
            error_ms += dur  # speaker confusion

    return float(error_ms) / float(total_ref_ms)


def compute_rtf(processing_time_ms: float, audio_duration_ms: float) -> float:
    """Compute Real-Time Factor RTF = T_proc / D_audio."""
    if audio_duration_ms <= 0.0:
        raise ValueError("audio_duration_ms must be strictly positive")
    if processing_time_ms < 0.0:
        raise ValueError("processing_time_ms must be non-negative")
    return float(processing_time_ms) / float(audio_duration_ms)


@dataclass(frozen=True, slots=True)
class CandidateBenchmarkMetrics:
    """Evaluation profile for a candidate ASR + Diarization configuration (Table 8)."""

    model_id: str
    wer: float
    der: float
    rtf: float
    latency_ms: float
    vram_mb: float

    @property
    def is_feasible(self) -> bool:
        """Check Equation (7) & Table 8 hard runtime constraints."""
        return (
            self.rtf < 0.5
            and self.latency_ms < 800.0
            and self.vram_mb <= 4_096.0
        )

    @property
    def meets_quality_targets(self) -> bool:
        """Check Table 8 accuracy targets (WER < 15%, DER < 20%)."""
        return self.wer < 0.15 and self.der < 0.20


def compute_pareto_objective(
    metrics: CandidateBenchmarkMetrics,
    *,
    vram_max_mb: float = 4_096.0,
    lambda_vram: float = 0.1,
) -> float:
    """Evaluate Equation (6) objective: WER(m) + DER(m) + lambda * (VRAM(m) / VRAM_max)."""
    if vram_max_mb <= 0.0:
        raise ValueError("vram_max_mb must be strictly positive")
    return (
        float(metrics.wer)
        + float(metrics.der)
        + float(lambda_vram) * (float(metrics.vram_mb) / float(vram_max_mb))
    )


def select_pareto_optimal_model(
    candidates: Sequence[CandidateBenchmarkMetrics],
    *,
    vram_max_mb: float = 4_096.0,
    lambda_vram: float = 0.1,
    require_quality_targets: bool = False,
) -> CandidateBenchmarkMetrics:
    """Select the Pareto-optimal model m* satisfying Equation (7) hard constraints."""
    feasible = [
        c
        for c in candidates
        if c.rtf < 0.5
        and c.latency_ms < 800.0
        and c.vram_mb <= vram_max_mb
        and (not require_quality_targets or c.meets_quality_targets)
    ]
    if not feasible:
        raise ValueError("No candidate model satisfies the feasible benchmark constraints")

    return min(
        feasible,
        key=lambda c: compute_pareto_objective(
            c,
            vram_max_mb=vram_max_mb,
            lambda_vram=lambda_vram,
        ),
    )
