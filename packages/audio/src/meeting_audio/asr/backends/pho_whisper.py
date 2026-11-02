"""PhoWhisper S06B Offline / Segmented ASR Backend (Checkpoint 7C.4.1).

Primary candidate:
    - S06B_SMALL_INT8 (``vinai/PhoWhisper-small``, CTranslate2 INT8)

Target mode:
    - Offline / Segmented meeting_audio.asr.
    - High-accuracy asynchronous reference / refinement engine.

Key Engineering Conditions:
    - Lazy loading: Instantiating :class:`PhoWhisperOfflineBackend` must NOT load the model.
      Loading occurs on first transcription request or explicit :meth:`ensure_loaded`.
    - Gate Defaults (Phase 7B):
        - condition_on_previous_text = False
        - vad_filter = False
        - without_timestamps = True
        - language = "vi"
        - beam_size = 1
        - device = "cpu"
        - compute_type = "int8"
        - num_threads = 4
    - 8 kHz -> 16 kHz resampling via :func:`meeting_audio.asr.audio_utils.prepare_audio_for_asr`.
    - Caller waveform immutability preserved.
    - No 100 ms Zipformer short-input guard applied.
    - words=None returned (word timestamps never fabricated).
    - Idempotent close().
    - Typed exceptions: ASRBackendInitializationError, ASRBackendInferenceError, ASRBackendClosedError.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from meeting_audio.asr.audio_utils import (
    prepare_audio_for_asr,
    validate_segment_audio,
)
from meeting_audio.asr.backends.sherpa_offline import (
    ASRBackendClosedError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    BackendLicenseInfo,
)
from meeting_audio.asr.contracts import ASRRequest, ASRResult
from meeting_audio.paths import models_root

_PHOWHISPER_LICENSE = BackendLicenseInfo(
    model_family="vinai/PhoWhisper-small",
    spdx_id="MIT",
    commercial_use_allowed=True,
    notice="MIT License (VinAI Research). Permissive open-source license.",
)


@dataclass(frozen=True, slots=True)
class PhoWhisperConfig:
    """Configuration for :class:`PhoWhisperOfflineBackend`.

    Default parameters conform strictly to Phase 7B Gate decisions.
    """

    model_dir: str | Path | None = None
    models_root: str | Path | None = None
    compute_type: str = "int8"
    device: str = "cpu"
    num_threads: int = 4
    language: str = "vi"
    beam_size: int = 1
    condition_on_previous_text: bool = False
    vad_filter: bool = False
    without_timestamps: bool = True
    local_files_only: bool = True
    backend_name: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.compute_type, str) or not self.compute_type.strip():
            raise ValueError("compute_type must be a non-empty string, e.g. 'int8', 'float32'.")
        if not isinstance(self.device, str) or not self.device.strip():
            raise ValueError("device must be a non-empty string, e.g. 'cpu', 'cuda'.")
        if isinstance(self.num_threads, bool) or not isinstance(self.num_threads, int) or self.num_threads < 1:
            raise ValueError(f"num_threads must be a positive integer >= 1, got {self.num_threads!r}.")
        if not isinstance(self.language, str) or not self.language.strip():
            raise ValueError("language must be a non-empty string, e.g. 'vi'.")
        if isinstance(self.beam_size, bool) or not isinstance(self.beam_size, int) or self.beam_size < 1:
            raise ValueError(f"beam_size must be a positive integer >= 1, got {self.beam_size!r}.")
        for field_name in (
            "condition_on_previous_text",
            "vad_filter",
            "without_timestamps",
            "local_files_only",
        ):
            val = getattr(self, field_name)
            if not isinstance(val, bool):
                raise TypeError(f"{field_name} must be a boolean, got {type(val).__name__}.")


def _default_phowhisper_model_dir() -> Path:
    """Resolve the repository's default PhoWhisper S06B CT2 INT8 model directory."""
    env_override = os.environ.get("MIA_PHOWHISPER_MODEL_DIR")
    if env_override:
        return Path(env_override).expanduser().resolve()
    env_models_root = os.environ.get("MIA_ASR_MODELS_DIR")
    if env_models_root:
        return Path(env_models_root).expanduser().resolve() / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"
    return models_root() / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"


def resolve_phowhisper_model_dir(config: PhoWhisperConfig) -> Path:
    """Resolve and validate the directory containing CTranslate2 PhoWhisper model files."""
    if config.model_dir is not None:
        target_dir = Path(config.model_dir).expanduser().resolve()
    elif config.models_root is not None:
        target_dir = Path(config.models_root).expanduser().resolve() / "S06_PhoWhisper" / "S06B_SMALL" / "ct2_int8"
    else:
        target_dir = _default_phowhisper_model_dir()

    if not target_dir.exists():
        raise ASRBackendInitializationError(
            f"PhoWhisper model directory does not exist: {target_dir}"
        )
    if not target_dir.is_dir():
        raise ASRBackendInitializationError(
            f"PhoWhisper model path is not a directory: {target_dir}"
        )

    model_bin = target_dir / "model.bin"
    if not model_bin.is_file() or model_bin.stat().st_size == 0:
        raise ASRBackendInitializationError(
            f"PhoWhisper CTranslate2 weights file missing or empty: {model_bin}"
        )

    config_json = target_dir / "config.json"
    if not config_json.is_file() or config_json.stat().st_size == 0:
        raise ASRBackendInitializationError(
            f"PhoWhisper CTranslate2 config file missing or empty: {config_json}"
        )

    return target_dir


class PhoWhisperOfflineBackend:
    """Production offline/segmented ASR adapter for PhoWhisper S06B SMALL INT8.

    Conforms to :class:`~meeting_audio.asr.protocol.ASRBackendProtocol`.
    """

    def __init__(
        self,
        config: PhoWhisperConfig | None = None,
        *,
        model_loader: Callable[..., Any] | None = None,
        **config_overrides: Any,
    ) -> None:
        if config is not None and config_overrides:
            raise ValueError("Provide either 'config' or keyword overrides, not both.")
        self._config = config if config is not None else PhoWhisperConfig(**config_overrides)
        self._backend_name = self._config.backend_name or "PhoWhisper_S06B_SMALL_INT8"
        self._model_loader = model_loader
        self._model: Any | None = None
        self._is_closed: bool = False
        self._inference_call_count: int = 0
        self._lock = threading.Lock()

    @property
    def backend_name(self) -> str:
        """Identifier of this backend instance."""
        return self._backend_name

    @property
    def config(self) -> PhoWhisperConfig:
        """Immutable configuration used by this backend."""
        return self._config

    @property
    def is_closed(self) -> bool:
        """True if :meth:`close` has been called on this backend."""
        return self._is_closed

    @property
    def is_loaded(self) -> bool:
        """True if the model is currently loaded in memory."""
        return self._model is not None

    @property
    def inference_call_count(self) -> int:
        """Number of requests that invoked inference."""
        return self._inference_call_count

    @property
    def license_info(self) -> BackendLicenseInfo:
        """Licensing metadata for the active model."""
        return _PHOWHISPER_LICENSE

    def _ensure_model_loaded(self) -> Any:
        """Load and return the underlying WhisperModel instance under lock."""
        with self._lock:
            if self._is_closed:
                raise ASRBackendClosedError(
                    f"Cannot initialize or access model on closed backend '{self._backend_name}'."
                )
            if self._model is not None:
                return self._model

            if self._model_loader is not None:
                try:
                    try:
                        loaded = self._model_loader(self._config)
                    except TypeError:
                        loaded = self._model_loader()
                except ASRBackendInitializationError:
                    raise
                except Exception as exc:
                    raise ASRBackendInitializationError(
                        f"Custom model_loader failed for {self._backend_name}: {exc}"
                    ) from exc
                if loaded is None or not hasattr(loaded, "transcribe"):
                    raise ASRBackendInitializationError(
                        "Custom model_loader returned an invalid object missing 'transcribe' method."
                    )
                self._model = loaded
                return self._model

            model_dir = resolve_phowhisper_model_dir(self._config)

            # Dynamic import to preserve compatibility when faster-whisper is not installed
            try:
                from faster_whisper import WhisperModel
            except (ImportError, ModuleNotFoundError) as exc:
                raise ASRBackendInitializationError(
                    "faster-whisper is not installed in the active Python environment. "
                    "Install 'faster-whisper' and 'ctranslate2' (e.g. via uv sync --all-packages --extra asr) "
                    "to use PhoWhisperOfflineBackend."
                ) from exc

            try:
                self._model = WhisperModel(
                    str(model_dir),
                    device=self._config.device,
                    compute_type=self._config.compute_type,
                    cpu_threads=self._config.num_threads,
                    local_files_only=self._config.local_files_only,
                )
            except Exception as exc:
                raise ASRBackendInitializationError(
                    f"Failed to initialize faster-whisper WhisperModel for "
                    f"{self._backend_name} from {model_dir}: {exc}"
                ) from exc

            return self._model

    def ensure_loaded(self) -> None:
        """Explicitly load the model before first transcription if desired."""
        self._ensure_model_loaded()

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
            allowed_keys = {
                "beam_size",
                "condition_on_previous_text",
                "vad_filter",
            }
            unknown_keys = set(request.decoding_options.keys()) - allowed_keys
            if unknown_keys:
                raise ValueError(
                    f"Unsupported per-request decoding_options {sorted(unknown_keys)} for "
                    f"{self._backend_name}; allowed per-request overrides: {sorted(allowed_keys)}."
                )

        validate_segment_audio(request.segment_audio)
        return request

    def transcribe(self, request: ASRRequest) -> ASRResult:
        """Transcribe one :class:`~meeting_audio.asr.contracts.ASRRequest` and return raw :class:`~meeting_audio.asr.contracts.ASRResult`.

        Execution Order:
            1. Verify backend is open (not closed).
            2. Validate request and audio integrity.
            3. Prepare 16 kHz contiguous float32 waveform (resampling 8 kHz -> 16 kHz via resample_poly if needed).
            4. Ensure model is loaded (lazy loading).
            5. Run faster-whisper transcribe inference under lock.
            6. Return ASRResult(..., words=None).
        """
        if self._is_closed:
            raise ASRBackendClosedError(
                f"Cannot call transcribe() on closed backend '{self._backend_name}'."
            )

        validated_req = self._validate_request(request)
        seg_audio = validated_req.segment_audio
        resolved_lang = validated_req.language or self._config.language

        # Audio preparation: 8 kHz -> 16 kHz resampling via resample_poly, immutable float32
        prepared = prepare_audio_for_asr(seg_audio)

        # Lazy loading of model
        model = self._ensure_model_loaded()

        beam_size = validated_req.decoding_options.get("beam_size", self._config.beam_size)
        vad_filter = validated_req.decoding_options.get("vad_filter", self._config.vad_filter)
        condition_on_previous_text = validated_req.decoding_options.get(
            "condition_on_previous_text", self._config.condition_on_previous_text
        )

        with self._lock:
            if self._is_closed:
                raise ASRBackendClosedError(
                    f"Backend '{self._backend_name}' was closed during operation."
                )
            try:
                segments_gen, _info = model.transcribe(
                    prepared.waveform_16k,
                    language=resolved_lang,
                    beam_size=beam_size,
                    without_timestamps=self._config.without_timestamps,
                    vad_filter=vad_filter,
                    condition_on_previous_text=condition_on_previous_text,
                )
                segments = list(segments_gen)
                text = " ".join(
                    getattr(s, "text", "").strip() for s in segments if getattr(s, "text", "").strip()
                ).strip()
            except ASRBackendInferenceError:
                raise
            except Exception as exc:
                raise ASRBackendInferenceError(
                    f"PhoWhisper inference failed on segment_id={prepared.segment_id} "
                    f"(duration={prepared.duration_s:.4f}s, backend={self._backend_name}): {exc}"
                ) from exc

            self._inference_call_count += 1

        return ASRResult(
            segment_id=prepared.segment_id,
            text=text,
            words=None,
            language=resolved_lang,
            backend_name=self._backend_name,
        )

    def close(self) -> None:
        """Idempotently close the backend and release loaded model references."""
        with self._lock:
            self._is_closed = True
            self._model = None

    def __enter__(self) -> PhoWhisperOfflineBackend:
        if self._is_closed:
            raise ASRBackendClosedError(f"Backend '{self._backend_name}' is already closed.")
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()
