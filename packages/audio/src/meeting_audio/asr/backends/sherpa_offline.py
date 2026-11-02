"""Sherpa-ONNX Zipformer Offline / Segmented ASR Backend (Checkpoint 7C.1).

Primary production candidate:
    - ``S02_OFF_INT8_T4`` (``hynt/ZipFormer-150M-CR-CTC-RNNT-6000h``, INT8 ONNX)

Secondary extensible offline variants:
    - ``S02_OFF_FP32`` (``hynt/ZipFormer-150M-CR-CTC-RNNT-6000h``, FP32 ONNX)
    - ``S01_OFF_INT8`` (``hynt/Zipformer-30M-RNNT-6000h``, INT8 ONNX)
    - ``S01_OFF_FP32`` (``hynt/Zipformer-30M-RNNT-6000h``, FP32 ONNX)

Key Engineering Conditions Enforced:
    - **C-01**: Implements :class:`~meeting_audio.asr.protocol.ASRBackendProtocol` for offline/segmented
      transcription without altering existing request/result contracts.
    - **C-02**: Conservative ``duration_s < 0.100`` (``< 1,600`` samples at 16 kHz,
      ``< 800`` samples at 8 kHz) short-input guard checked on original request
      metadata before resampling; returns a valid empty :class:`~meeting_audio.asr.contracts.ASRResult`
      without zero-padding and without invoking ``sherpa-onnx``.
    - **C-03**: Internal 8 kHz -> 16 kHz resampling via ``scipy.signal.resample_poly(up=2, down=1)``
      in :mod:`meeting_audio.asr.audio_utils` while preserving original audio immutability and
      timestamp coordinate origin.
    - **C-04**: Returns ``words=None`` by default; never fabricates word timestamps
      from subword emission frames or equal-duration intervals.
    - **C-05**: Exposes configurable ``blank_penalty`` with initial integration default
      ``blank_penalty = 0.0`` (treated as a binding integration configuration /
      hypothesis to be benchmarked against ``0.25`` in 7C.5, NOT a proven
      hallucination fix). Rejects unsupported ``repetition_penalty``.
    - **C-07**: Exposes configurable ``num_threads`` with a conservative default of ``2``
      (concurrent CPU scheduling under full load remains to be measured in 7C.5).
    - **C-08**: Surfaces ``CC-BY-NC-ND-4.0`` non-commercial license metadata.
"""

from __future__ import annotations

import math
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping

from meeting_audio.asr.audio_utils import (
    DEFAULT_OFFLINE_MIN_DURATION_S,
    EMPIRICALLY_PROBED_SHORT_INPUT_MODELS,
    MODEL_TARGET_SAMPLE_RATE,
    is_short_segment_audio,
    prepare_audio_for_asr,
    validate_segment_audio,
)
from meeting_audio.asr.contracts import ASRRequest, ASRResult
from meeting_audio.paths import models_root


class ASRBackendError(RuntimeError):
    """Base runtime error for ASR backend operations."""


class ASRBackendInitializationError(ASRBackendError):
    """Raised when an ASR backend cannot be initialized (missing dependency, bad paths, or ONNX load error)."""


class ASRBackendInferenceError(ASRBackendError):
    """Raised when an initialized ASR backend fails during stream creation or inference."""


class ASRBackendClosedError(ASRBackendError):
    """Raised when transcription is requested on a closed ASR backend."""


@dataclass(frozen=True, slots=True)
class BackendLicenseInfo:
    """License and commercial compliance metadata for an ASR model."""

    model_family: str
    spdx_id: str
    commercial_use_allowed: bool
    notice: str


@dataclass(frozen=True, slots=True)
class _OfflineVariantSpec:
    variant_name: str
    model_family: str
    relative_subdir: str
    encoder_filename: str
    decoder_filename: str
    joiner_filename: str
    tokens_filename: str
    empirically_probed_short_guard: bool
    license_info: BackendLicenseInfo


_HYNT_ZIPFORMER_LICENSE = BackendLicenseInfo(
    model_family="hynt/ZipFormer-RNNT-6000h",
    spdx_id="CC-BY-NC-ND-4.0",
    commercial_use_allowed=False,
    notice=(
        "Non-commercial license (CC-BY-NC-ND-4.0). Commercial deployment requires "
        "separate rightsholder clearance or replacement with a commercially licensed model."
    ),
)

_VARIANT_SPECS: dict[str, _OfflineVariantSpec] = {
    "S02_OFF_INT8_T4": _OfflineVariantSpec(
        variant_name="S02_OFF_INT8_T4",
        model_family="hynt/ZipFormer-150M-CR-CTC-RNNT-6000h",
        relative_subdir="S02_Zipformer_150M",
        encoder_filename="encoder-epoch-11-avg-2.int8.onnx",
        decoder_filename="decoder-epoch-11-avg-2.int8.onnx",
        joiner_filename="joiner-epoch-11-avg-2.int8.onnx",
        tokens_filename="config.json",
        empirically_probed_short_guard=True,
        license_info=_HYNT_ZIPFORMER_LICENSE,
    ),
    "S02_OFF_FP32": _OfflineVariantSpec(
        variant_name="S02_OFF_FP32",
        model_family="hynt/ZipFormer-150M-CR-CTC-RNNT-6000h",
        relative_subdir="S02_Zipformer_150M",
        encoder_filename="encoder-epoch-11-avg-2.onnx",
        decoder_filename="decoder-epoch-11-avg-2.onnx",
        joiner_filename="joiner-epoch-11-avg-2.onnx",
        tokens_filename="config.json",
        empirically_probed_short_guard=False,
        license_info=_HYNT_ZIPFORMER_LICENSE,
    ),
    "S01_OFF_INT8": _OfflineVariantSpec(
        variant_name="S01_OFF_INT8",
        model_family="hynt/Zipformer-30M-RNNT-6000h",
        relative_subdir="S01_Zipformer_30M/offline",
        encoder_filename="encoder-epoch-20-avg-10.int8.onnx",
        decoder_filename="decoder-epoch-20-avg-10.int8.onnx",
        joiner_filename="joiner-epoch-20-avg-10.int8.onnx",
        tokens_filename="config.json",
        empirically_probed_short_guard=True,
        license_info=_HYNT_ZIPFORMER_LICENSE,
    ),
    "S01_OFF_FP32": _OfflineVariantSpec(
        variant_name="S01_OFF_FP32",
        model_family="hynt/Zipformer-30M-RNNT-6000h",
        relative_subdir="S01_Zipformer_30M/offline",
        encoder_filename="encoder-epoch-20-avg-10.onnx",
        decoder_filename="decoder-epoch-20-avg-10.onnx",
        joiner_filename="joiner-epoch-20-avg-10.onnx",
        tokens_filename="config.json",
        empirically_probed_short_guard=False,
        license_info=_HYNT_ZIPFORMER_LICENSE,
    ),
}


@dataclass(frozen=True, slots=True)
class SherpaOfflineModelPaths:
    """Resolved and validated filesystem paths for a Sherpa-ONNX offline transducer model."""

    model_dir: Path
    encoder_path: Path
    decoder_path: Path
    joiner_path: Path
    tokens_path: Path


@dataclass(frozen=True, slots=True)
class SherpaOfflineConfig:
    """Configuration for :class:`SherpaZipformerOfflineBackend`.

    Notes:
        - ``blank_penalty`` defaults to ``0.0`` per Phase 7C.1 Condition C-05
          (an integration configuration hypothesis to be evaluated against ``0.25``
          in 7C.5, NOT a proven silence-hallucination fix).
        - ``num_threads`` defaults to ``2`` per Condition C-07 (concurrent CPU
          scheduling under multi-component load will be measured in 7C.5).
        - ``min_duration_s`` defaults to ``0.100`` (100 ms conservative offline
          guard per Condition C-02).
    """

    model_variant: str = "S02_OFF_INT8_T4"
    model_dir: str | Path | None = None
    models_root: str | Path | None = None
    encoder_path: str | Path | None = None
    decoder_path: str | Path | None = None
    joiner_path: str | Path | None = None
    tokens_path: str | Path | None = None
    num_threads: int = 2
    blank_penalty: float = 0.0
    decoding_method: str = "greedy_search"
    min_duration_s: float = DEFAULT_OFFLINE_MIN_DURATION_S
    sample_rate: int = MODEL_TARGET_SAMPLE_RATE
    feature_dim: int = 80
    provider: str = "cpu"
    backend_name: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.model_variant, str) or self.model_variant not in _VARIANT_SPECS:
            raise ValueError(
                f"Unsupported model_variant={self.model_variant!r}. "
                f"Supported variants: {sorted(_VARIANT_SPECS.keys())}"
            )
        if isinstance(self.num_threads, bool) or not isinstance(self.num_threads, int) or self.num_threads < 1:
            raise ValueError(f"num_threads must be a positive integer >= 1, got {self.num_threads!r}.")
        if isinstance(self.blank_penalty, bool) or not isinstance(
            self.blank_penalty, (int, float)
        ):
            raise TypeError(f"blank_penalty must be a finite real number, got {self.blank_penalty!r}.")
        bp = float(self.blank_penalty)
        if not math.isfinite(bp):
            raise ValueError(f"blank_penalty must be finite, got {bp}.")
        object.__setattr__(self, "blank_penalty", bp)

        if not isinstance(self.decoding_method, str) or self.decoding_method not in (
            "greedy_search",
            "modified_beam_search",
        ):
            raise ValueError(
                f"decoding_method must be 'greedy_search' or 'modified_beam_search', "
                f"got {self.decoding_method!r}."
            )

        if isinstance(self.min_duration_s, bool) or not isinstance(
            self.min_duration_s, (int, float)
        ):
            raise TypeError("min_duration_s must be a real number in seconds.")
        min_dur = float(self.min_duration_s)
        if not math.isfinite(min_dur) or min_dur < 0.0:
            raise ValueError(f"min_duration_s must be a finite non-negative float, got {min_dur}.")
        object.__setattr__(self, "min_duration_s", min_dur)

        if self.sample_rate != MODEL_TARGET_SAMPLE_RATE:
            raise ValueError(
                f"SherpaOfflineConfig sample_rate must be {MODEL_TARGET_SAMPLE_RATE}, "
                f"got {self.sample_rate}."
            )
        if isinstance(self.feature_dim, bool) or not isinstance(self.feature_dim, int) or self.feature_dim <= 0:
            raise ValueError(f"feature_dim must be a positive integer, got {self.feature_dim!r}.")
        if not isinstance(self.provider, str) or not self.provider.strip():
            raise ValueError("provider must be a non-empty string.")


def _default_models_root() -> Path:
    """Resolve the repository's default ASR models root without hardcoded machine paths."""
    env_override = os.environ.get("MIA_ASR_MODELS_DIR")
    if env_override:
        return Path(env_override).expanduser().resolve()
    return models_root()


def _validate_tokens_file(tokens_path: Path) -> None:
    """Verify ``tokens_path`` is a readable, non-empty plain-text token-to-ID file (not JSON)."""
    if not tokens_path.exists() or not tokens_path.is_file():
        raise ASRBackendInitializationError(
            f"Tokens file does not exist or is not a regular file: {tokens_path}"
        )
    try:
        size = tokens_path.stat().st_size
        if size == 0:
            raise ASRBackendInitializationError(f"Tokens file is empty: {tokens_path}")
        with tokens_path.open("r", encoding="utf-8") as fh:
            first_non_empty = ""
            for line in fh:
                stripped = line.strip()
                if stripped:
                    first_non_empty = stripped
                    break
    except ASRBackendInitializationError:
        raise
    except Exception as exc:
        raise ASRBackendInitializationError(
            f"Failed to read tokens file '{tokens_path}': {exc}"
        ) from exc

    if not first_non_empty:
        raise ASRBackendInitializationError(f"Tokens file contains only whitespace: {tokens_path}")
    # Guard against accidentally pointing at a real JSON config file instead of plain-text tokens
    if first_non_empty.startswith("{") or first_non_empty.startswith("["):
        raise ASRBackendInitializationError(
            f"Tokens file '{tokens_path}' appears to be JSON rather than a plain-text "
            "sherpa-onnx token-to-ID mapping."
        )
    parts = first_non_empty.rsplit(maxsplit=1)
    if len(parts) != 2 or not parts[1].isdigit():
        raise ASRBackendInitializationError(
            f"Tokens file '{tokens_path}' first line '{first_non_empty}' does not match "
            "expected '<token> <int_id>' format."
        )


def resolve_sherpa_offline_model_paths(config: SherpaOfflineConfig) -> SherpaOfflineModelPaths:
    """Resolve and validate encoder, decoder, joiner, and tokens paths for ``config``."""
    spec = _VARIANT_SPECS[config.model_variant]
    if config.model_dir is not None:
        base_dir = Path(config.model_dir).expanduser().resolve()
    else:
        root_dir = (
            Path(config.models_root).expanduser().resolve()
            if config.models_root is not None
            else _default_models_root()
        )
        base_dir = (root_dir / spec.relative_subdir).resolve()

    encoder_path = (
        Path(config.encoder_path).expanduser().resolve()
        if config.encoder_path is not None
        else (base_dir / spec.encoder_filename).resolve()
    )
    decoder_path = (
        Path(config.decoder_path).expanduser().resolve()
        if config.decoder_path is not None
        else (base_dir / spec.decoder_filename).resolve()
    )
    joiner_path = (
        Path(config.joiner_path).expanduser().resolve()
        if config.joiner_path is not None
        else (base_dir / spec.joiner_filename).resolve()
    )
    tokens_path = (
        Path(config.tokens_path).expanduser().resolve()
        if config.tokens_path is not None
        else (base_dir / spec.tokens_filename).resolve()
    )

    for label, path in (
        ("encoder", encoder_path),
        ("decoder", decoder_path),
        ("joiner", joiner_path),
    ):
        if not path.exists() or not path.is_file():
            raise ASRBackendInitializationError(
                f"Missing {label} ONNX file for {config.model_variant}: {path}"
            )
        if path.stat().st_size == 0:
            raise ASRBackendInitializationError(
                f"Empty {label} ONNX file for {config.model_variant}: {path}"
            )

    _validate_tokens_file(tokens_path)

    return SherpaOfflineModelPaths(
        model_dir=base_dir,
        encoder_path=encoder_path,
        decoder_path=decoder_path,
        joiner_path=joiner_path,
        tokens_path=tokens_path,
    )


def _default_offline_transducer_factory(**kwargs: Any) -> Any:
    """Lazily import ``sherpa_onnx`` and construct ``OfflineRecognizer.from_transducer``."""
    try:
        import sherpa_onnx
    except ImportError as exc:
        raise ASRBackendInitializationError(
            "Required runtime dependency 'sherpa-onnx' is not installed in the active "
            "Python environment. Install 'sherpa-onnx' (e.g., via uv sync --all-packages --extra asr) "
            "to use SherpaZipformerOfflineBackend."
        ) from exc

    return sherpa_onnx.OfflineRecognizer.from_transducer(**kwargs)


def _extract_sherpa_text(result_obj: Any) -> str:
    """Extract normalized transcript text from a ``sherpa-onnx`` offline stream result."""
    if result_obj is None:
        raise ASRBackendInferenceError("sherpa-onnx stream returned None result.")
    if isinstance(result_obj, str):
        return result_obj.strip()
    if hasattr(result_obj, "text"):
        text_val = getattr(result_obj, "text")
        if not isinstance(text_val, str):
            raise ASRBackendInferenceError(
                f"sherpa-onnx stream.result.text must be a str, got {type(text_val).__name__}."
            )
        return text_val.strip()
    raise ASRBackendInferenceError(
        f"Unexpected sherpa-onnx stream.result type without .text attribute: {type(result_obj).__name__}."
    )


class SherpaZipformerOfflineBackend:
    """Production offline/segmented ASR adapter for S02 Zipformer 150M INT8 (and compatible variants).

    Conforms to :class:`~meeting_audio.asr.protocol.ASRBackendProtocol`.
    """

    def __init__(
        self,
        config: SherpaOfflineConfig | None = None,
        *,
        recognizer_factory: Callable[..., Any] | None = None,
        **config_overrides: Any,
    ) -> None:
        if config is not None and config_overrides:
            raise ValueError("Provide either 'config' or keyword overrides, not both.")
        self._config = config if config is not None else SherpaOfflineConfig(**config_overrides)
        self._spec = _VARIANT_SPECS[self._config.model_variant]
        self._backend_name = self._config.backend_name or self._config.model_variant
        self._paths = resolve_sherpa_offline_model_paths(self._config)

        init_kwargs: dict[str, Any] = {
            "tokens": str(self._paths.tokens_path),
            "encoder": str(self._paths.encoder_path),
            "decoder": str(self._paths.decoder_path),
            "joiner": str(self._paths.joiner_path),
            "num_threads": self._config.num_threads,
            "sample_rate": self._config.sample_rate,
            "feature_dim": self._config.feature_dim,
            "decoding_method": self._config.decoding_method,
            "blank_penalty": self._config.blank_penalty,
            "provider": self._config.provider,
        }
        self._init_kwargs = init_kwargs

        factory = recognizer_factory or _default_offline_transducer_factory
        try:
            recognizer = factory(**init_kwargs)
        except ASRBackendInitializationError:
            raise
        except Exception as exc:
            raise ASRBackendInitializationError(
                f"Failed to initialize sherpa-onnx OfflineRecognizer for "
                f"{self._config.model_variant}: {exc}"
            ) from exc

        if recognizer is None or not hasattr(recognizer, "create_stream") or not hasattr(
            recognizer, "decode_stream"
        ):
            raise ASRBackendInitializationError(
                "Recognizer factory returned an invalid object missing create_stream/decode_stream."
            )

        self._recognizer: Any | None = recognizer
        self._lock = threading.Lock()
        self._is_closed: bool = False
        self._short_input_skip_count: int = 0
        self._inference_call_count: int = 0

    @property
    def backend_name(self) -> str:
        """Identifier of this backend instance."""
        return self._backend_name

    @property
    def config(self) -> SherpaOfflineConfig:
        """Immutable configuration used by this backend."""
        return self._config

    @property
    def model_paths(self) -> SherpaOfflineModelPaths:
        """Validated filesystem paths for encoder, decoder, joiner, and tokens."""
        return self._paths

    @property
    def recognizer_init_kwargs(self) -> Mapping[str, Any]:
        """Read-only copy of the exact keyword arguments passed to the recognizer factory."""
        return dict(self._init_kwargs)

    @property
    def license_info(self) -> BackendLicenseInfo:
        """Licensing metadata for the active model variant (Condition C-08)."""
        return self._spec.license_info

    @property
    def is_short_guard_empirically_probed(self) -> bool:
        """True if this exact model variant's short-input crash transition was empirically probed."""
        return self._config.model_variant in EMPIRICALLY_PROBED_SHORT_INPUT_MODELS

    @property
    def is_closed(self) -> bool:
        """True if :meth:`close` has been called on this backend."""
        return self._is_closed

    @property
    def short_input_skip_count(self) -> int:
        """Number of requests skipped by the ``< 100 ms`` short-input guard."""
        return self._short_input_skip_count

    @property
    def inference_call_count(self) -> int:
        """Number of requests that invoked ``sherpa-onnx`` inference."""
        return self._inference_call_count

    def _validate_request(self, request: object) -> ASRRequest:
        if not isinstance(request, ASRRequest):
            raise TypeError(f"request must be an instance of ASRRequest, got {type(request).__name__}.")
        if request.task != "transcribe":
            raise ValueError(
                f"Unsupported task={request.task!r} for {self._backend_name}; "
                "only task='transcribe' is supported."
            )
        if request.language is not None:
            lang_norm = request.language.strip().lower()
            if lang_norm not in ("vi", "vn", "vietnamese"):
                raise ValueError(
                    f"Unsupported language={request.language!r} for {self._backend_name}; "
                    "only Vietnamese ('vi') is supported."
                )

        if request.decoding_options:
            if "repetition_penalty" in request.decoding_options:
                raise ValueError(
                    "Unsupported decoding option 'repetition_penalty': sherpa-onnx 2.0.1 "
                    "OfflineRecognizerConfig does not support repetition_penalty."
                )
            unknown_keys = set(request.decoding_options.keys())
            if unknown_keys:
                raise ValueError(
                    f"Unsupported per-request decoding_options {sorted(unknown_keys)} for "
                    f"{self._backend_name}; configure recognizer parameters via SherpaOfflineConfig."
                )

        validate_segment_audio(request.segment_audio)
        return request

    def transcribe(self, request: ASRRequest) -> ASRResult:
        """Transcribe one :class:`~meeting_audio.asr.contracts.ASRRequest` and return a raw :class:`~meeting_audio.asr.contracts.ASRResult`.

        Execution Order:
            1. Verify backend is open (not closed).
            2. Validate ``request`` and ``request.segment_audio`` integrity.
            3. Evaluate ``< 100 ms`` short-input guard on the original request metadata
               before resampling; if short, return empty ``ASRResult`` immediately.
            4. Prepare 16 kHz contiguous ``float32`` waveform (resampling 8 kHz -> 16 kHz if needed).
            5. Run ``sherpa-onnx`` offline transducer recognition.
            6. Return ``ASRResult(..., words=None)``.
        """
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot call transcribe() on closed backend '{self._backend_name}'."
                )

        validated_req = self._validate_request(request)
        seg_audio = validated_req.segment_audio
        resolved_lang = validated_req.language or "vi"

        # Condition C-02: Check short-input guard BEFORE resampling or invoking sherpa-onnx
        if is_short_segment_audio(seg_audio, min_duration_s=self._config.min_duration_s):
            with self._lock:
                self._short_input_skip_count += 1
            return ASRResult(
                segment_id=int(seg_audio.segment_id),
                text="",
                words=None,
                language=resolved_lang,
                backend_name=self._backend_name,
            )

        # Condition C-03: Prepare 16 kHz float32 audio (resampling 8 kHz -> 16 kHz via resample_poly)
        prepared = prepare_audio_for_asr(seg_audio)

        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot call transcribe() on closed backend '{self._backend_name}'."
                )
            try:
                stream = self._recognizer.create_stream()
                stream.accept_waveform(self._config.sample_rate, prepared.waveform_16k)
                self._recognizer.decode_stream(stream)
                if not hasattr(stream, "result"):
                    raise ASRBackendInferenceError("sherpa-onnx stream missing .result attribute after decode.")
                text = _extract_sherpa_text(stream.result)
            except ASRBackendInferenceError:
                raise
            except Exception as exc:
                raise ASRBackendInferenceError(
                    f"sherpa-onnx inference failed on segment_id={prepared.segment_id} "
                    f"(duration={prepared.duration_s:.4f}s, backend={self._backend_name}): {exc}"
                ) from exc

            self._inference_call_count += 1

        # Condition C-04: Return words=None (do not fabricate word timestamps)
        return ASRResult(
            segment_id=prepared.segment_id,
            text=text,
            words=None,
            language=resolved_lang,
            backend_name=self._backend_name,
        )

    def close(self) -> None:
        """Release underlying recognizer reference and mark backend closed."""
        with self._lock:
            self._is_closed = True
            self._recognizer = None

    def __enter__(self) -> SherpaZipformerOfflineBackend:
        if self._is_closed:
            raise ASRBackendClosedError(f"Backend '{self._backend_name}' is already closed.")
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()
