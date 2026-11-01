"""
VAD/pipeline/noncausal.py

Non-Causal Offline Runner (VADNonCausalRunner) and Bidirectional Noise-Floor Fusion
for Multi-Band Adaptive VAD.

Provides an offline execution path that leverages full future audio context:
  1. Forward feature extraction over the complete waveform.
  2. Forward Layer 2 NoiseEstimator update.
  3. Reverse Layer 2 NoiseEstimator update on time-reversed features.
  4. Per-band, per-frame bidirectional noise-floor fusion:
     - Detects startup warm-up contamination in the forward pass and substitutes
       reliable reverse noise estimates.
     - Detects stale forward estimates during upward noise transitions (using
       stuck flags, SFM flat spectral cues, and unrecovered tail steps) and
       transitions to the forward-propagating reverse floor.
     - Gates reverse estimates to prevent reverse vowel-coda leakage.
  5. Layer 3 Adaptive Sigmoid Scoring using the fused noise floor and warmup mask.
  6. Layer 4 State Machine segmentation and segment finalization.

Preserves causal algorithms in Layers 1-4 as frozen references without modifying
their internal logic.
"""
from __future__ import annotations

import os
import sys
from typing import List, Optional, Sequence, Tuple

import numpy as np

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from VAD.feature_extraction import DEFAULT_BANDS_HZ, FeatureExtractor, VADFeatures  # noqa: E402
from VAD.noise_estimator import NoiseConfig, NoiseEstimator, NoiseOutput  # noqa: E402
from VAD.pipeline.contracts import (  # noqa: E402
    PipelineMode,
    VADDiagnostics,
    VADResult,
    VADSegment,
    validate_sample_rate,
)
from VAD.sigmoid import SigmoidConfig, SigmoidOutput, SigmoidScorer  # noqa: E402
from VAD.state_machine import StateMachineConfig, StateMachineOutput, VADStateMachine  # noqa: E402


def reconstruct_strong(
    snr_db: np.ndarray,
    update_mask: np.ndarray,
    warmup: np.ndarray,
    cfg: NoiseConfig,
) -> np.ndarray:
    """
    Reconstruct strong noise update frames per band based on consecutive frames
    below snr_noise_db and active update_mask.
    """
    n, T = snr_db.shape
    strong = np.zeros((n, T), dtype=bool)
    for b in range(n):
        run = 0
        for t in range(T):
            if warmup[t]:
                run = 0
                continue
            if snr_db[b, t] < cfg.snr_noise_db:
                run += 1
            else:
                run = 0
            if run >= cfg.strong_confirm_frames and update_mask[b, t]:
                strong[b, t] = True
    return strong


def find_stale_spans(
    snr_db: np.ndarray,
    update_mask: np.ndarray,
    stuck: np.ndarray,
    warmup: np.ndarray,
    other_nf: np.ndarray,
    self_nf: np.ndarray,
    other_upd: np.ndarray,
    other_warm: np.ndarray,
    other_stuck: np.ndarray,
    sfm: np.ndarray,
    cfg: NoiseConfig,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Identify time intervals where the forward estimator has become stale
    (frozen or unrecovered after an upward noise transition).

    Returns:
        stale: (n_bands, T) boolean mask of stale frames.
        strong: (n_bands, T) boolean mask of strong noise update frames.
    """
    n, T = snr_db.shape
    strong = reconstruct_strong(snr_db, update_mask, warmup, cfg)
    flat = sfm > cfg.sfm_thresh
    other_trust = (~other_warm[None, :]) & (~other_stuck)
    stale = np.zeros((n, T), dtype=bool)
    step_onsets: List[int] = []

    for b in range(n):
        t = 0
        while t < T:
            if warmup[t] or strong[b, t]:
                t += 1
                continue
            t0 = t
            while t < T and (not warmup[t]) and (not strong[b, t]):
                t += 1
            t1 = t - 1

            span_stuck = bool(stuck[b, t0 : t1 + 1].any())
            span_tail = (t1 == T - 1) and int(
                (
                    flat[t0 : t1 + 1]
                    & other_upd[b, t0 : t1 + 1]
                    & other_trust[b, t0 : t1 + 1]
                    & (other_nf[b, t0 : t1 + 1] > self_nf[b, t0 : t1 + 1])
                ).sum()
            ) >= cfg.init_frames

            if span_stuck or span_tail:
                stale[b, t0 : t1 + 1] = True
                step_onsets.append(t0)

    # Cross-band propagation of step onsets
    for b in range(n):
        t = 0
        while t < T:
            if warmup[t] or strong[b, t]:
                t += 1
                continue
            t0 = t
            while t < T and (not warmup[t]) and (not strong[b, t]):
                t += 1
            t1 = t - 1
            for onset in step_onsets:
                if t0 <= onset <= t1:
                    stale[b, t0 : t1 + 1] = True
                    break

    return stale, strong


def fuse_bidirectional_noise(
    feats: VADFeatures,
    out_f: NoiseOutput,
    out_r_raw: NoiseOutput,
    cfg: NoiseConfig,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Perform per-band, per-frame bidirectional noise floor fusion.

    Args:
        feats: VADFeatures extracted across the entire waveform.
        out_f: NoiseOutput from forward NoiseEstimator pass.
        out_r_raw: NoiseOutput from reverse NoiseEstimator pass (time-reversed index space).
        cfg: NoiseConfig defining thresholds and floor minimum.

    Returns:
        nf_fused: (n_bands, T) float32 fused noise floor.
        warm_fused: (T,) boolean mask indicating uninformative warmup frames.
    """
    bp = feats.band_power
    sfm = feats.sfm
    n, T = bp.shape

    nf_f = out_f.noise_floor
    warm_f = out_f.warmup
    stuck_f = out_f.stuck

    # Align reverse outputs to chronological forward time
    nf_r = out_r_raw.noise_floor[:, ::-1]
    upd_r = out_r_raw.update_mask[:, ::-1]
    stuck_r = out_r_raw.stuck[:, ::-1]
    warm_r = out_r_raw.warmup[::-1]

    warm_fused = (warm_f & warm_r).copy()
    nf_fused = nf_f.copy()
    if T == 0:
        return nf_fused.astype(np.float32), warm_fused

    stale_f, _ = find_stale_spans(
        out_f.snr_db,
        out_f.update_mask,
        stuck_f,
        warm_f,
        nf_r,
        nf_f,
        upd_r,
        warm_r,
        stuck_r,
        sfm,
        cfg,
    )
    rev_trust = (~warm_r[None, :]) & (~stuck_r)

    warm_end_f = min(T, cfg.init_frames) - 1
    init_nf_f = nf_f[:, warm_end_f]

    for b in range(n):
        init_contam = bool(
            rev_trust[b, warm_end_f] and (init_nf_f[b] > nf_r[b, warm_end_f])
        )
        for t in range(T):
            if warm_f[t]:
                nf_fused[b, t] = (
                    nf_r[b, t]
                    if (init_contam and rev_trust[b, t])
                    else init_nf_f[b]
                )
                continue
            if init_contam:
                if rev_trust[b, t] and nf_f[b, t] > nf_r[b, t]:
                    nf_fused[b, t] = nf_r[b, t]
                    continue
                else:
                    init_contam = False
            if stale_f[b, t] and rev_trust[b, t] and nf_r[b, t] > nf_f[b, t]:
                nf_fused[b, t] = nf_r[b, t]

    nf_fused = np.maximum(nf_fused, cfg.floor_min).astype(np.float32)
    return nf_fused, warm_fused


def process_noncausal_audio(
    audio: np.ndarray,
    sample_rate: int,
    noise_config: Optional[NoiseConfig] = None,
    sigmoid_config: Optional[SigmoidConfig] = None,
    state_machine_config: Optional[StateMachineConfig] = None,
    bands_hz: Sequence[Tuple[float, float]] = DEFAULT_BANDS_HZ,
    debug: bool = False,
    return_diagnostics: bool = False,
) -> VADResult:
    """
    Execute full offline non-causal VAD processing on a complete mono audio waveform.
    """
    sr = validate_sample_rate(sample_rate)
    cfg_noise = noise_config or NoiseConfig()
    cfg_sigmoid = sigmoid_config or SigmoidConfig()
    cfg_sm = state_machine_config or StateMachineConfig()

    num_bands = len(bands_hz)
    total_samples = len(audio)
    total_duration = float(total_samples / sr) if total_samples > 0 else 0.0

    # 1. Feature Extraction (whole waveform)
    fe = FeatureExtractor(sample_rate=sr, bands_hz=bands_hz, debug=debug)
    feats_chunk = fe.process_chunk(audio)
    feats_tail = fe.flush()

    if feats_chunk.num_frames == 0 and feats_tail.num_frames == 0:
        empty_diag = None
        if return_diagnostics:
            empty_diag = VADDiagnostics(
                frame_scores=np.empty(0, dtype=np.float32),
                speech_mask=np.empty(0, dtype=bool),
                states=np.empty(0, dtype=np.int8),
                warmup_mask=np.empty(0, dtype=bool),
                noise_floor=np.empty((num_bands, 0), dtype=np.float32),
                snr_db=np.empty((num_bands, 0), dtype=np.float32),
            )
        return VADResult(
            segments=[],
            num_frames=0,
            duration_s=total_duration,
            diagnostics=empty_diag,
        )

    if feats_tail.num_frames > 0:
        bp = np.concatenate([feats_chunk.band_power, feats_tail.band_power], axis=1)
        sfm = np.concatenate([feats_chunk.sfm, feats_tail.sfm])
        all_feats = VADFeatures(band_power=bp, sfm=sfm)
    else:
        all_feats = feats_chunk

    total_frames = all_feats.num_frames

    # 2. Forward Noise Estimation
    est_f = NoiseEstimator(num_bands=num_bands, config=cfg_noise, debug=debug)
    out_f = est_f.update(all_feats)

    # 3. Reverse Noise Estimation
    feats_r = VADFeatures(
        band_power=all_feats.band_power[:, ::-1],
        sfm=all_feats.sfm[::-1],
    )
    est_r = NoiseEstimator(num_bands=num_bands, config=cfg_noise, debug=debug)
    out_r = est_r.update(feats_r)

    # 4. Bidirectional Noise-Floor Fusion
    nf_fused, warm_fused = fuse_bidirectional_noise(all_feats, out_f, out_r, cfg_noise)

    # Compute fused SNR
    floor_min = cfg_noise.floor_min
    snr_db = 10.0 * np.log10(
        np.maximum(all_feats.band_power / np.maximum(nf_fused, floor_min), 1e-10)
    )
    snr_db = np.clip(snr_db, cfg_noise.snr_min_db, cfg_noise.snr_max_db)
    snr_db[:, warm_fused] = 0.0
    snr_db = snr_db.astype(np.float32)

    upd_r = out_r.update_mask[:, ::-1]
    stuck_r = out_r.stuck[:, ::-1]
    fused_noise_out = NoiseOutput(
        noise_floor=nf_fused,
        snr_db=snr_db,
        update_mask=out_f.update_mask | upd_r,
        stuck=out_f.stuck & stuck_r,
        warmup=warm_fused,
        is_noise=(snr_db < cfg_noise.snr_noise_db).all(axis=0),
    )

    # 5. Layer 3 Adaptive Sigmoid Scoring
    scorer = SigmoidScorer(num_bands=num_bands, config=cfg_sigmoid, debug=debug)
    s_out: SigmoidOutput = scorer.score(all_feats, fused_noise_out)

    # 6. Layer 4 State Machine Segmentation
    sm = VADStateMachine(hop_seconds=fe.hop_seconds, config=cfg_sm, debug=debug)
    sm_chunk: StateMachineOutput = sm.process_chunk(s_out)
    sm_flush_segs = sm.flush()

    all_raw_segs = list(sm_chunk.segments) + list(sm_flush_segs)
    segments = [
        VADSegment(start_time_s=round(float(s), 6), end_time_s=round(float(e), 6))
        for s, e in all_raw_segs
    ]

    # Diagnostics if requested
    diag: Optional[VADDiagnostics] = None
    if return_diagnostics:
        diag = VADDiagnostics(
            frame_scores=s_out.score,
            speech_mask=sm_chunk.speech_mask,
            states=sm_chunk.states,
            warmup_mask=s_out.warmup,
            noise_floor=nf_fused,
            snr_db=snr_db,
        )

    return VADResult(
        segments=segments,
        num_frames=total_frames,
        duration_s=total_duration,
        diagnostics=diag,
    )


class VADNonCausalRunner:
    """
    Dedicated Non-Causal Offline VAD Runner.

    Employs bidirectional forward/reverse noise-floor fusion to resolve
    initial warm-up contamination and freeze latency on upward noise transitions.
    """

    def __init__(
        self,
        sample_rate: int = 16000,
        noise_config: Optional[NoiseConfig] = None,
        sigmoid_config: Optional[SigmoidConfig] = None,
        state_machine_config: Optional[StateMachineConfig] = None,
        debug: bool = False,
        return_diagnostics: bool = False,
        bands_hz: Sequence[Tuple[float, float]] = DEFAULT_BANDS_HZ,
    ) -> None:
        self._sample_rate = validate_sample_rate(sample_rate)
        self._noise_config = noise_config
        self._sigmoid_config = sigmoid_config
        self._state_machine_config = state_machine_config
        self._debug = bool(debug)
        self._return_diagnostics = bool(return_diagnostics)
        self._bands_hz = bands_hz

    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def hop_seconds(self) -> float:
        return 0.005

    @property
    def num_bands(self) -> int:
        return len(self._bands_hz)

    @property
    def mode(self) -> PipelineMode:
        return PipelineMode.OFFLINE_NONCAUSAL

    @property
    def causal(self) -> bool:
        return False

    def reset(self) -> None:
        return None

    def _validate_waveform(self, audio: np.ndarray) -> np.ndarray:
        if audio is None:
            raise TypeError("Audio waveform cannot be None.")
        if not isinstance(audio, np.ndarray):
            audio = np.asarray(audio)

        if np.iscomplexobj(audio):
            raise ValueError("Audio waveform must be real-valued, got complex dtype.")
        if audio.ndim != 1:
            raise ValueError(
                f"Audio waveform must be a 1-D mono array, got ndim={audio.ndim} with shape {audio.shape}."
            )
        if not (np.issubdtype(audio.dtype, np.floating) or np.issubdtype(audio.dtype, np.integer)):
            raise TypeError(f"Audio waveform must have numeric dtype, got {audio.dtype}.")

        if audio.dtype != np.float32:
            audio = audio.astype(np.float32, copy=False)

        if self._debug and len(audio) > 0:
            if not np.isfinite(audio).all():
                raise ValueError("Audio waveform contains NaN or Inf.")

        return audio

    def process_audio(
        self,
        audio: np.ndarray,
        sample_rate: Optional[int] = None,
        return_diagnostics: Optional[bool] = None,
    ) -> VADResult:
        sr = self._sample_rate if sample_rate is None else validate_sample_rate(sample_rate)
        audio = self._validate_waveform(audio)
        want_diag = self._return_diagnostics if return_diagnostics is None else bool(return_diagnostics)

        return process_noncausal_audio(
            audio=audio,
            sample_rate=sr,
            noise_config=self._noise_config,
            sigmoid_config=self._sigmoid_config,
            state_machine_config=self._state_machine_config,
            bands_hz=self._bands_hz,
            debug=self._debug,
            return_diagnostics=want_diag,
        )

    def process_file(
        self,
        audio: np.ndarray,
        sample_rate: Optional[int] = None,
        return_diagnostics: Optional[bool] = None,
    ) -> VADResult:
        return self.process_audio(
            audio=audio,
            sample_rate=sample_rate,
            return_diagnostics=return_diagnostics,
        )

    def __repr__(self) -> str:
        return (
            f"VADNonCausalRunner(sr={self._sample_rate}, hop={self.hop_seconds*1000:.1f}ms, "
            f"bands={self.num_bands}, mode={self.mode.value})"
        )
