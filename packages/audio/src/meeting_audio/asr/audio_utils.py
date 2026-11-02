"""Audio validation, short-input guard, and 8 kHz -> 16 kHz resampling for ASR backends.

This module sits exclusively in the ASR adapter preparation layer. It does not
modify ``VAD/`` or ``Dictionary/STFT.py`` and never mutates the caller's
:class:`~meeting_audio.vad.pipeline.asr_contracts.SpeechSegmentAudio`.

Short-Input Guard Policy (Condition C-02):
    - ``DEFAULT_OFFLINE_MIN_DURATION_S = 0.100`` (100 ms: 1,600 samples at 16 kHz,
      800 samples at 8 kHz) is a conservative offline Zipformer adapter policy,
      NOT a universal model architecture boundary.
    - Empirical probing on ``sherpa-onnx 2.0.1`` / ``onnxruntime 1.31.1`` verified
      that both ``S02_OFF_INT8_T4`` (``encoder-epoch-11-avg-2.int8.onnx``) and
      ``S01_OFF_INT8`` (``encoder-epoch-20-avg-10.int8.onnx``) fail in
      Conv2dFrontend at ``<= 80 ms`` (``<= 6`` Fbank frames) and succeed starting at
      ``85 ms`` (``>= 7`` Fbank frames), with the observed transition at ``84-85 ms``.
      FP32 offline exports were not separately probed for their exact millisecond
      transition and share the conservative ``100 ms`` policy when configured.
    - This policy is NOT automatically applied to ``S06B`` (PhoWhisper) or native
      streaming meeting_audio.asr.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Tuple

import numpy as np
from scipy.signal import firwin, resample_poly, upfirdn

from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio
from meeting_audio.vad.pipeline.contracts import validate_sample_rate

MODEL_TARGET_SAMPLE_RATE: int = 16000
DEFAULT_OFFLINE_MIN_DURATION_S: float = 0.100

EMPIRICALLY_PROBED_SHORT_INPUT_MODELS: Tuple[str, ...] = (
    "S02_OFF_INT8_T4",
    "S01_OFF_INT8",
)


@dataclass(frozen=True, slots=True)
class PreparedASRAudio:
    """Validated, immutable 16 kHz mono float32 waveform prepared for ASR model input.

    Source timeline coordinates (``crop_start_time_s``, ``crop_end_time_s``,
    ``duration_s``) remain anchored to the original ``SpeechSegmentAudio`` so
    downstream timestamp projection is invariant to internal resampling.
    """

    segment_id: int
    waveform_16k: np.ndarray
    model_sample_rate: int
    source_sample_rate: int
    source_num_samples: int
    model_num_samples: int
    duration_s: float
    crop_start_time_s: float
    crop_end_time_s: float
    was_resampled: bool

    def __post_init__(self) -> None:
        if self.model_sample_rate != MODEL_TARGET_SAMPLE_RATE:
            raise ValueError(
                f"PreparedASRAudio model_sample_rate must be {MODEL_TARGET_SAMPLE_RATE}, "
                f"got {self.model_sample_rate}."
            )
        validate_sample_rate(self.source_sample_rate)
        if not isinstance(self.waveform_16k, np.ndarray) or self.waveform_16k.ndim != 1:
            raise ValueError("waveform_16k must be a 1-D numpy.ndarray.")
        if self.waveform_16k.dtype != np.float32:
            raise TypeError(f"waveform_16k must have dtype float32, got {self.waveform_16k.dtype}.")
        if not self.waveform_16k.flags["C_CONTIGUOUS"]:
            raise ValueError("waveform_16k must be C-contiguous.")
        if self.waveform_16k.shape[0] != self.model_num_samples:
            raise ValueError(
                f"waveform_16k length ({self.waveform_16k.shape[0]}) != "
                f"model_num_samples ({self.model_num_samples})."
            )
        expected_model_dur = self.model_num_samples / float(self.model_sample_rate)
        if not math.isclose(self.duration_s, expected_model_dur, rel_tol=0.0, abs_tol=1e-9):
            raise ValueError(
                f"PreparedASRAudio duration_s ({self.duration_s}) does not match "
                f"model_num_samples / model_sample_rate ({expected_model_dur})."
            )


def validate_waveform_array(waveform: object) -> np.ndarray:
    """Validate that ``waveform`` is a non-empty 1-D finite floating-point array in [-1.0, 1.0].

    Returns the original array without mutating it.
    """
    if isinstance(waveform, PreparedASRAudio):
        raise TypeError(
            "Received PreparedASRAudio where raw waveform was expected; "
            "double resampling or re-preparation is prohibited."
        )
    if waveform is None or not isinstance(waveform, np.ndarray):
        raise TypeError("waveform must be a numpy.ndarray.")
    if waveform.ndim != 1:
        raise ValueError(f"waveform must be a 1-D mono array, got shape {waveform.shape}.")
    if not np.issubdtype(waveform.dtype, np.floating):
        raise TypeError(f"waveform must have a floating-point dtype, got {waveform.dtype}.")
    if waveform.size == 0:
        raise ValueError("waveform cannot be empty.")
    if not np.isfinite(waveform).all():
        raise ValueError("waveform contains NaN or Inf values.")
    min_val = float(waveform.min())
    max_val = float(waveform.max())
    if min_val < -1.0 or max_val > 1.0:
        raise ValueError(
            f"waveform samples must be normalized to [-1.0, 1.0], got range [{min_val}, {max_val}]."
        )
    return waveform


def validate_streaming_chunk_array(chunk: object, *, allow_empty: bool = False) -> np.ndarray:
    """Validate a 1-D mono floating-point streaming audio chunk in [-1.0, 1.0].

    Never mutates ``chunk``.
    """
    if isinstance(chunk, PreparedASRAudio):
        raise TypeError(
            "Received PreparedASRAudio where raw streaming chunk was expected; "
            "double resampling is prohibited."
        )
    if chunk is None or not isinstance(chunk, np.ndarray):
        raise TypeError("chunk must be a numpy.ndarray.")
    if chunk.ndim != 1:
        raise ValueError(f"chunk must be a 1-D mono array, got shape {chunk.shape}.")
    if not np.issubdtype(chunk.dtype, np.floating):
        raise TypeError(f"chunk must have a floating-point dtype, got {chunk.dtype}.")
    if chunk.size == 0:
        if allow_empty:
            return chunk
        raise ValueError("chunk cannot be empty.")
    if not np.isfinite(chunk).all():
        raise ValueError("chunk contains NaN or Inf values.")
    min_val = float(chunk.min())
    max_val = float(chunk.max())
    if min_val < -1.0 or max_val > 1.0:
        raise ValueError(
            f"chunk samples must be normalized to [-1.0, 1.0], got range [{min_val}, {max_val}]."
        )
    return chunk


def validate_segment_audio(segment_audio: object) -> SpeechSegmentAudio:
    """Validate all audio, sample-rate, and timeline consistency invariants on ``SpeechSegmentAudio``."""
    if isinstance(segment_audio, PreparedASRAudio):
        raise TypeError(
            "Received PreparedASRAudio where SpeechSegmentAudio was expected; "
            "double resampling is prohibited."
        )
    if not isinstance(segment_audio, SpeechSegmentAudio):
        raise TypeError(
            f"segment_audio must be an instance of SpeechSegmentAudio, "
            f"got {type(segment_audio).__name__}."
        )

    sr = validate_sample_rate(segment_audio.sample_rate)
    waveform = validate_waveform_array(segment_audio.waveform)

    crop_start_sample = int(segment_audio.crop_start_sample)
    crop_end_sample = int(segment_audio.crop_end_sample)
    expected_samples = crop_end_sample - crop_start_sample
    if expected_samples <= 0:
        raise ValueError(
            f"Invalid crop sample bounds: crop_start_sample={crop_start_sample}, "
            f"crop_end_sample={crop_end_sample}."
        )
    if waveform.shape[0] != expected_samples:
        raise ValueError(
            f"Duration/sample-count mismatch: waveform has {waveform.shape[0]} samples, "
            f"expected {expected_samples} from crop sample bounds."
        )

    expected_start_s = crop_start_sample / float(sr)
    expected_end_s = crop_end_sample / float(sr)
    expected_duration_s = expected_samples / float(sr)

    crop_start_s = float(segment_audio.crop_start_time_s)
    crop_end_s = float(segment_audio.crop_end_time_s)
    duration_s = float(segment_audio.duration_s)

    if not (math.isfinite(crop_start_s) and math.isfinite(crop_end_s) and math.isfinite(duration_s)):
        raise ValueError("crop_start_time_s, crop_end_time_s, and duration_s must be finite.")

    if not math.isclose(crop_start_s, expected_start_s, rel_tol=0.0, abs_tol=1e-9):
        raise ValueError(
            f"crop_start_time_s ({crop_start_s}) does not match "
            f"crop_start_sample / sample_rate ({expected_start_s})."
        )
    if not math.isclose(crop_end_s, expected_end_s, rel_tol=0.0, abs_tol=1e-9):
        raise ValueError(
            f"crop_end_time_s ({crop_end_s}) does not match "
            f"crop_end_sample / sample_rate ({expected_end_s})."
        )
    if not math.isclose(duration_s, expected_duration_s, rel_tol=0.0, abs_tol=1e-9):
        raise ValueError(
            f"duration_s ({duration_s}) does not match "
            f"waveform.shape[0] / sample_rate ({expected_duration_s})."
        )

    return segment_audio


def compute_min_samples(
    sample_rate: int,
    min_duration_s: float = DEFAULT_OFFLINE_MIN_DURATION_S,
) -> int:
    """Compute the exact sample-count threshold for ``min_duration_s`` at ``sample_rate``.

    At ``min_duration_s = 0.100``:
        - ``16000 Hz`` -> ``1,600 samples``
        - ``8000 Hz``  -> ``800 samples``
    """
    sr = validate_sample_rate(sample_rate)
    if isinstance(min_duration_s, bool) or not isinstance(
        min_duration_s, (int, float, np.integer, np.floating)
    ):
        raise TypeError("min_duration_s must be a real number in seconds.")
    min_dur = float(min_duration_s)
    if not math.isfinite(min_dur) or min_dur < 0.0:
        raise ValueError(f"min_duration_s must be a finite non-negative float, got {min_dur}.")
    return int(round(min_dur * sr))


def is_short_segment_audio(
    segment_audio: SpeechSegmentAudio,
    min_duration_s: float = DEFAULT_OFFLINE_MIN_DURATION_S,
) -> bool:
    """Evaluate the short-input guard on the original ``SpeechSegmentAudio`` before resampling.

    Validates ``segment_audio`` first so malformed inputs raise ``TypeError`` / ``ValueError``
    rather than being masked as short segments.
    """
    validated = validate_segment_audio(segment_audio)
    min_samples = compute_min_samples(validated.sample_rate, min_duration_s=min_duration_s)
    # Check both sample count and duration (with 1e-9 tolerance for exact boundary like 0.100s)
    if validated.waveform.shape[0] < min_samples:
        return True
    if float(validated.duration_s) + 1e-9 < float(min_duration_s):
        return True
    return False


def resample_waveform_to_16k(waveform: np.ndarray, sample_rate: int) -> np.ndarray:
    """Prepare a 1-D contiguous ``float32`` waveform at 16 kHz without mutating ``waveform``.

    - If ``sample_rate == 16000``, returns an immutable contiguous ``float32`` copy without resampling.
    - If ``sample_rate == 8000``, upsamples by 2x via ``scipy.signal.resample_poly(waveform, up=2, down=1)``.
    """
    sr = validate_sample_rate(sample_rate)
    raw = validate_waveform_array(waveform)

    if sr == MODEL_TARGET_SAMPLE_RATE:
        out = np.array(raw, dtype=np.float32, copy=True, order="C")
    else:
        # 8000 Hz -> 16000 Hz (exact 2:1 polyphase rational resampling)
        src_f32 = np.ascontiguousarray(raw, dtype=np.float32)
        resampled = resample_poly(src_f32, up=2, down=1)
        out = np.ascontiguousarray(resampled, dtype=np.float32)
        expected_len = 2 * raw.shape[0]
        if out.shape != (expected_len,):
            raise RuntimeError(
                f"Resampled waveform length mismatch: expected ({expected_len},), got {out.shape}."
            )
        if not np.isfinite(out).all():
            raise RuntimeError("Resampled waveform contains non-finite values.")

    out.flags.writeable = False
    return out


def prepare_audio_for_asr(segment_audio: SpeechSegmentAudio) -> PreparedASRAudio:
    """Validate ``segment_audio`` and produce an immutable 16 kHz :class:`PreparedASRAudio`.

    Never mutates ``segment_audio`` or ``segment_audio.waveform``.
    Prevents double resampling by rejecting :class:`PreparedASRAudio` inputs.
    """
    validated = validate_segment_audio(segment_audio)
    sr = validated.sample_rate
    src_samples = int(validated.waveform.shape[0])
    waveform_16k = resample_waveform_to_16k(validated.waveform, sr)
    was_resampled = sr != MODEL_TARGET_SAMPLE_RATE

    return PreparedASRAudio(
        segment_id=int(validated.segment_id),
        waveform_16k=waveform_16k,
        model_sample_rate=MODEL_TARGET_SAMPLE_RATE,
        source_sample_rate=sr,
        source_num_samples=src_samples,
        model_num_samples=int(waveform_16k.shape[0]),
        duration_s=float(validated.duration_s),
        crop_start_time_s=float(validated.crop_start_time_s),
        crop_end_time_s=float(validated.crop_end_time_s),
        was_resampled=was_resampled,
    )


def _build_polyphase_2x_filter() -> np.ndarray:
    """Build the exact 42-tap zero-pre-padded FIR filter used by ``scipy.signal.resample_poly(x, up=2, down=1)``."""
    half_len = 20  # 10 * max(up=2, down=1)
    h = firwin(2 * half_len + 1, 0.5, window=("kaiser", 5.0)).astype(np.float32) * 2.0
    h_pad = np.concatenate([np.zeros(1, dtype=np.float32), h])
    h_pad.flags.writeable = False
    return h_pad


_POLYPHASE_2X_H_PAD: np.ndarray = _build_polyphase_2x_filter()
_POLYPHASE_2X_HALF_SPAN_8K: int = 10  # 10 samples at 8 kHz = 1.25 ms filter history & lookahead


class StatefulResampler8kTo16k:
    """Stateful streaming polyphase resampler from 8 kHz to 16 kHz (Condition C-03).

    Guarantees exact sample-by-sample equivalence with whole-waveform
    ``scipy.signal.resample_poly(waveform, up=2, down=1)`` across arbitrary
    streaming packet sizes while maintaining a strictly bounded 20-sample
    (2.5 ms at 8 kHz) sliding filter state:
        - ``_hist``: 10 past 8 kHz samples (1.25 ms causal filter history).
        - ``_pending``: up to 10 lookahead 8 kHz samples (1.25 ms group-delay centering).

    Sample Accounting:
        - Before :meth:`flush`: when ``total_input_samples >= 10``,
          ``total_output_samples == 2 * (total_input_samples - 10)``.
        - After :meth:`flush`: ``total_output_samples == 2 * total_input_samples``
          and the concatenated output across all :meth:`process_chunk` calls plus
          :meth:`flush` equals ``resample_poly(full_waveform, up=2, down=1)``.
    """

    def __init__(self) -> None:
        self._h_pad = _POLYPHASE_2X_H_PAD
        self._hist: np.ndarray = np.zeros(_POLYPHASE_2X_HALF_SPAN_8K, dtype=np.float32)
        self._pending: np.ndarray = np.empty(0, dtype=np.float32)
        self._total_input_samples: int = 0
        self._total_output_samples: int = 0
        self._is_flushed: bool = False

    @property
    def source_sample_rate(self) -> int:
        return 8000

    @property
    def target_sample_rate(self) -> int:
        return MODEL_TARGET_SAMPLE_RATE

    @property
    def lookahead_samples_8k(self) -> int:
        """Number of 8 kHz lookahead samples held before emission (10 samples = 1.25 ms)."""
        return _POLYPHASE_2X_HALF_SPAN_8K

    @property
    def pending_samples_8k(self) -> int:
        """Current buffered lookahead samples at 8 kHz (always bounded <= 10)."""
        return int(self._pending.shape[0])

    @property
    def total_input_samples(self) -> int:
        """Cumulative 8 kHz input samples accepted since initialization or last reset."""
        return self._total_input_samples

    @property
    def total_output_samples(self) -> int:
        """Cumulative 16 kHz output samples emitted since initialization or last reset."""
        return self._total_output_samples

    @property
    def is_flushed(self) -> bool:
        """True if :meth:`flush` has been called on the current stream."""
        return self._is_flushed

    def reset(self) -> None:
        """Reset filter history, pending lookahead, and counters for a new stream."""
        self._hist = np.zeros(_POLYPHASE_2X_HALF_SPAN_8K, dtype=np.float32)
        self._pending = np.empty(0, dtype=np.float32)
        self._total_input_samples = 0
        self._total_output_samples = 0
        self._is_flushed = False

    def process_chunk(self, chunk_8k: np.ndarray) -> np.ndarray:
        """Accept an 8 kHz mono float32 chunk and return ready 16 kHz samples.

        Never mutates ``chunk_8k``. Returned array is C-contiguous, float32, and read-only.
        """
        if self._is_flushed:
            raise RuntimeError(
                "Cannot call process_chunk() after StatefulResampler8kTo16k has been flushed; "
                "call reset() first."
            )

        raw = validate_streaming_chunk_array(chunk_8k, allow_empty=True)
        if raw.size == 0:
            empty = np.empty(0, dtype=np.float32)
            empty.flags.writeable = False
            return empty

        chunk_f32 = np.ascontiguousarray(raw, dtype=np.float32)
        self._total_input_samples += int(chunk_f32.shape[0])
        self._pending = np.concatenate([self._pending, chunk_f32])

        if self._pending.shape[0] <= _POLYPHASE_2X_HALF_SPAN_8K:
            empty = np.empty(0, dtype=np.float32)
            empty.flags.writeable = False
            return empty

        n_emit_8k = int(self._pending.shape[0]) - _POLYPHASE_2X_HALF_SPAN_8K
        window_k = np.concatenate([self._hist, self._pending])
        y_win = upfirdn(self._h_pad, window_k, up=2, down=1)
        out = np.ascontiguousarray(y_win[41 : 41 + 2 * n_emit_8k], dtype=np.float32)

        # Retain only the last 10 emitted samples in _hist and the last 10 lookahead samples in _pending
        total_w = int(window_k.shape[0])
        self._hist = window_k[
            total_w - 2 * _POLYPHASE_2X_HALF_SPAN_8K : total_w - _POLYPHASE_2X_HALF_SPAN_8K
        ].copy()
        self._pending = window_k[total_w - _POLYPHASE_2X_HALF_SPAN_8K :].copy()

        self._total_output_samples += int(out.shape[0])
        out.flags.writeable = False
        return out

    def flush(self) -> np.ndarray:
        """Flush any remaining buffered 8 kHz lookahead samples and return the final 16 kHz tail.

        Idempotent on repeated calls: a second call while already flushed returns an empty array.
        """
        if self._is_flushed:
            empty = np.empty(0, dtype=np.float32)
            empty.flags.writeable = False
            return empty

        self._is_flushed = True
        n_emit_8k = int(self._pending.shape[0])
        if n_emit_8k == 0:
            empty = np.empty(0, dtype=np.float32)
            empty.flags.writeable = False
            return empty

        zero_tail = np.zeros(_POLYPHASE_2X_HALF_SPAN_8K, dtype=np.float32)
        window_k = np.concatenate([self._hist, self._pending, zero_tail])
        y_win = upfirdn(self._h_pad, window_k, up=2, down=1)
        out = np.ascontiguousarray(y_win[41 : 41 + 2 * n_emit_8k], dtype=np.float32)

        self._pending = np.empty(0, dtype=np.float32)
        self._total_output_samples += int(out.shape[0])
        out.flags.writeable = False
        return out

