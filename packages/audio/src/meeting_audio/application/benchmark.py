"""Pareto Benchmark & Model Selection Evaluator (Section 2.7, Equations 6-7, Table 8).

Implements empirical evaluation metrics (WER, DER, RTF) and constrained
multi-objective Pareto selection for candidate ASR + Diarization model pairs.
"""

from __future__ import annotations

import math
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass


def compute_wer(reference: str, hypothesis: str) -> float:
    """Compute Word Error Rate (WER) via word-level Levenshtein dynamic programming."""
    ref_norm = unicodedata.normalize("NFC", reference).strip().lower().split()
    hyp_norm = unicodedata.normalize("NFC", hypothesis).strip().lower().split()

    if not ref_norm:
        return 0.0 if not hyp_norm else 1.0

    n = len(ref_norm)
    m = len(hyp_norm)
    dp = list(range(m + 1))

    for i in range(1, n + 1):
        prev_diag = dp[0]
        dp[0] = i
        for j in range(1, m + 1):
            temp = dp[j]
            cost = 0 if ref_norm[i - 1] == hyp_norm[j - 1] else 1
            dp[j] = min(
                dp[j] + 1,         # deletion
                dp[j - 1] + 1,     # insertion
                prev_diag + cost,  # substitution / match
            )
            prev_diag = temp

    return float(dp[m]) / float(n)


def compute_der(
    reference_turns: Sequence[tuple[int, int, str]],
    hypothesis_turns: Sequence[tuple[int, int, str]],
) -> float:
    """Compute time-weighted Diarization Error Rate (DER) over millisecond intervals.

    Supports multi-speaker overlapping segments and deduplicates redundant interval tuples
    on each elementary sub-interval [t0, t1]:
      error(t0, t1) = (t1 - t0) * (max(|Ref|, |Hyp|) - |Ref ∩ Hyp|)
    normalized by total reference speaker-time.
    """
    valid_ref = [(s, e, spk) for s, e, spk in reference_turns if e > s]
    valid_hyp = [(s, e, spk) for s, e, spk in hypothesis_turns if e > s]

    if not valid_ref:
        return 0.0 if not valid_hyp else 1.0

    boundaries: set[int] = set()
    for start, end, _ in valid_ref:
        boundaries.add(start)
        boundaries.add(end)
    for start, end, _ in valid_hyp:
        boundaries.add(start)
        boundaries.add(end)

    sorted_pts = sorted(boundaries)
    total_ref_ms = 0
    error_ms = 0

    for k in range(len(sorted_pts) - 1):
        t0, t1 = sorted_pts[k], sorted_pts[k + 1]
        dur = t1 - t0
        if dur <= 0:
            continue

        ref_spks = {spk for s, e, spk in valid_ref if s <= t0 and e >= t1}
        hyp_spks = {spk for s, e, spk in valid_hyp if s <= t0 and e >= t1}

        n_ref = len(ref_spks)
        n_hyp = len(hyp_spks)
        n_common = len(ref_spks & hyp_spks)

        total_ref_ms += dur * n_ref
        error_ms += dur * (max(n_ref, n_hyp) - n_common)

    if total_ref_ms <= 0:
        return 0.0 if error_ms <= 0 else 1.0

    return float(error_ms) / float(total_ref_ms)


def compute_rtf(processing_time_ms: float, audio_duration_ms: float) -> float:
    """Compute Real-Time Factor RTF = T_proc / D_audio."""
    proc = float(processing_time_ms)
    dur = float(audio_duration_ms)
    if not math.isfinite(dur) or dur <= 0.0:
        raise ValueError("audio_duration_ms must be finite and strictly positive")
    if not math.isfinite(proc) or proc < 0.0:
        raise ValueError("processing_time_ms must be finite and non-negative")
    return proc / dur


@dataclass(frozen=True, slots=True)
class CandidateBenchmarkMetrics:
    """Evaluation profile for a candidate ASR + Diarization configuration (Table 8)."""

    model_id: str
    wer: float
    der: float
    rtf: float
    latency_ms: float
    vram_mb: float

    def __post_init__(self) -> None:
        if not self.model_id or not self.model_id.strip():
            raise ValueError("model_id must not be blank")
        for name, val in (
            ("wer", self.wer),
            ("der", self.der),
            ("rtf", self.rtf),
            ("latency_ms", self.latency_ms),
            ("vram_mb", self.vram_mb),
        ):
            fval = float(val)
            if not math.isfinite(fval) or fval < 0.0:
                raise ValueError(f"{name} must be finite and non-negative, got {val!r}")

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
    if not math.isfinite(vram_max_mb) or vram_max_mb <= 0.0:
        raise ValueError("vram_max_mb must be finite and strictly positive")
    if not math.isfinite(lambda_vram) or lambda_vram < 0.0:
        raise ValueError("lambda_vram must be finite and non-negative")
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
    if not math.isfinite(vram_max_mb) or vram_max_mb <= 0.0:
        raise ValueError("vram_max_mb must be finite and strictly positive")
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
