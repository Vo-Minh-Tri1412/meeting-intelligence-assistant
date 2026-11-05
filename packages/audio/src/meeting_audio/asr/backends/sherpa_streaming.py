"""Sherpa-ONNX Zipformer Native Streaming ASR Backend & Session (Checkpoint 7C.2).

Primary candidate:
    - ``S01_STREAM_CHUNK32_T4`` (640 ms nominal chunk, 130 ms right context / lookahead)

Secondary low-latency profile:
    - ``S01_STREAM_CHUNK16_T4`` (320 ms nominal chunk, 130 ms right context / lookahead)

Model family:
    - ``hynt/Zipformer-30M-RNNT-Streaming-6000h`` via ``sherpa-onnx`` ``OnlineRecognizer.from_transducer``

Artifact Precision & Provenance Note:
    - On-disk streaming checkpoints in ``ASR_Benchmark/Models/S01_Zipformer_30M/streaming/``
      are ``*-epoch-31-avg-11-chunk-{16,32}-left-128.fp16.onnx`` (internal FP16 weights
      with float32 ONNX graph I/O tensors).
    - Direct inspection of ``ASR_Benchmark/experiments/S01/run_round1_zipformer.py``
      (lines 54-60 and 206) verified that the Phase 7B Round 1 benchmark loaded these
      exact ``.fp16.onnx`` files and recorded ``"precision": "FP16 ONNX"`` in the
      raw summary JSON artifacts. Earlier prose tables referring to S01 streaming as
      INT8 conflated S01 streaming with ``S01_OFF_INT8`` (offline).
"""

from __future__ import annotations

import hashlib
import os
import threading
import uuid
from pathlib import Path
from typing import Any, Callable, Mapping

import numpy as np

from meeting_audio.asr.audio_utils import (
    MODEL_TARGET_SAMPLE_RATE,
    StatefulResampler8kTo16k,
    validate_streaming_chunk_array,
)
from meeting_audio.asr.backends.sherpa_offline import (
    ASRBackendClosedError,
    ASRBackendError,
    ASRBackendInferenceError,
    ASRBackendInitializationError,
    BackendLicenseInfo,
    _validate_tokens_file,
)
from meeting_audio.asr.streaming_contracts import (
    STREAMING_PROFILE_SPECS,
    StreamingArtifactMetadata,
    StreamingASRConfig,
    StreamingASRFinalResult,
    StreamingASRPartialResult,
    StreamingChunkProfile,
    StreamingChunkProfileSpec,
    StreamingSessionState,
)
from meeting_audio.paths import models_root
from meeting_audio.vad.pipeline.contracts import validate_sample_rate
from meeting_audio.vad.pipeline.ingest import SampleDiscontinuityError


class ASRStreamSessionStateError(ASRBackendError):
    """Raised when an invalid lifecycle state transition is attempted on a streaming ASR session."""


_S01_STREAMING_LICENSE = BackendLicenseInfo(
    model_family="hynt/Zipformer-30M-RNNT-Streaming-6000h",
    spdx_id="CC-BY-NC-ND-4.0",
    commercial_use_allowed=False,
    notice=(
        "Non-commercial license (CC-BY-NC-ND-4.0). Commercial deployment requires "
        "separate rightsholder clearance or replacement with a commercially licensed model."
    ),
)


def _default_models_root() -> Path:
    env_override = os.environ.get("MIA_ASR_MODELS_DIR")
    if env_override:
        return Path(env_override).expanduser().resolve()
    return models_root()


def _compute_sha256_prefix(path: Path, length: int = 16) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            block = fh.read(1024 * 1024)
            if not block:
                break
            h.update(block)
    return h.hexdigest()[:length]


def _check_no_cross_profile_filename_mixup(
    profile: StreamingChunkProfile,
    spec: StreamingChunkProfileSpec,
    label: str,
    path: Path,
) -> None:
    """Prevent loading Chunk 32 files under a Chunk 16 profile (or vice versa)."""
    fname_lower = path.name.lower()
    expected_tag = f"chunk-{spec.chunk_tag}"
    for other_tag in ("chunk-16", "chunk-32", "chunk-64"):
        if other_tag != expected_tag and other_tag in fname_lower:
            raise ASRBackendInitializationError(
                f"Cross-profile model file mix-up detected for {profile.value}: "
                f"{label} path '{path.name}' contains '{other_tag}', expected '{expected_tag}'."
            )


def resolve_sherpa_streaming_model_paths(
    config: StreamingASRConfig,
) -> StreamingArtifactMetadata:
    """Resolve and validate ONNX triplet and tokens paths for ``config``, recording provenance metadata."""
    profile = StreamingChunkProfile.from_value(config.profile)
    spec = STREAMING_PROFILE_SPECS[profile]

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

    sizes: dict[str, int] = {}
    for label, path in (
        ("encoder", encoder_path),
        ("decoder", decoder_path),
        ("joiner", joiner_path),
    ):
        if not path.exists() or not path.is_file():
            raise ASRBackendInitializationError(
                f"Missing {label} ONNX file for {profile.value}: {path}"
            )
        st_size = path.stat().st_size
        if st_size == 0:
            raise ASRBackendInitializationError(
                f"Empty {label} ONNX file for {profile.value}: {path}"
            )
        _check_no_cross_profile_filename_mixup(profile, spec, label, path)
        sizes[label] = st_size

    _validate_tokens_file(tokens_path)
    tokens_size = tokens_path.stat().st_size

    enc_sha = _compute_sha256_prefix(encoder_path)
    dec_sha = _compute_sha256_prefix(decoder_path)
    join_sha = _compute_sha256_prefix(joiner_path)

    # Guard against cross-profile content swap even if filenames were renamed
    for other_prof, other_spec in STREAMING_PROFILE_SPECS.items():
        if other_prof != profile and enc_sha == other_spec.expected_encoder_sha256_prefix:
            raise ASRBackendInitializationError(
                f"Cross-profile encoder content mix-up: encoder '{encoder_path}' has SHA-256 prefix "
                f"{enc_sha} matching {other_prof.value}, but backend is configured for {profile.value}."
            )

    matches_round1 = (
        enc_sha == spec.expected_encoder_sha256_prefix
        and dec_sha == spec.expected_decoder_sha256_prefix
        and join_sha == spec.expected_joiner_sha256_prefix
    )

    provenance_note = (
        "Verified exact SHA-256 match with Phase 7B Round 1 benchmark ONNX artifacts "
        "(FP16 internal weights, float32 graph I/O, recorded as 'FP16 ONNX' in run_round1_zipformer.py)."
        if matches_round1
        else "Custom or test ONNX artifacts loaded; SHA-256 differs from Phase 7B Round 1 benchmark files."
    )

    return StreamingArtifactMetadata(
        profile=profile,
        chunk_tag=spec.chunk_tag,
        nominal_chunk_ms=spec.nominal_chunk_ms,
        right_context_ms=spec.right_context_ms,
        model_dir=base_dir,
        encoder_path=encoder_path,
        decoder_path=decoder_path,
        joiner_path=joiner_path,
        tokens_path=tokens_path,
        encoder_size_bytes=sizes["encoder"],
        decoder_size_bytes=sizes["decoder"],
        joiner_size_bytes=sizes["joiner"],
        tokens_size_bytes=tokens_size,
        encoder_sha256_prefix=enc_sha,
        decoder_sha256_prefix=dec_sha,
        joiner_sha256_prefix=join_sha,
        weight_precision=spec.weight_precision,
        io_tensor_precision=spec.io_tensor_precision,
        matches_round1_benchmark_artifacts=matches_round1,
        provenance_note=provenance_note,
    )


def _default_online_transducer_factory(**kwargs: Any) -> Any:
    """Lazily import ``sherpa_onnx`` and construct ``OnlineRecognizer.from_transducer``."""
    try:
        import sherpa_onnx
    except ImportError as exc:
        raise ASRBackendInitializationError(
            "Required runtime dependency 'sherpa-onnx' is not installed in the active "
            "Python environment. Install 'sherpa-onnx' (e.g., via uv sync --all-packages --extra asr) "
            "to use SherpaZipformerStreamingBackend."
        ) from exc

    return sherpa_onnx.OnlineRecognizer.from_transducer(**kwargs)


def _extract_online_text(raw_res: Any) -> str:
    """Extract normalized transcript text from ``recognizer.get_result(stream)``."""
    if raw_res is None:
        raise ASRBackendInferenceError("sherpa-onnx OnlineRecognizer.get_result() returned None.")
    if isinstance(raw_res, str):
        return raw_res.strip()
    if hasattr(raw_res, "text"):
        text_val = getattr(raw_res, "text")
        if not isinstance(text_val, str):
            raise ASRBackendInferenceError(
                f"sherpa-onnx get_result().text must be a str, got {type(text_val).__name__}."
            )
        return text_val.strip()
    raise ASRBackendInferenceError(
        f"Unexpected sherpa-onnx get_result() return type: {type(raw_res).__name__}."
    )


class SherpaZipformerStreamingSession:
    """Isolated, stateful per-stream ASR session created by :class:`SherpaZipformerStreamingBackend`.

    Conforms to :class:`~meeting_audio.asr.streaming_protocol.StreamingASRSessionProtocol`.
    """

    def __init__(
        self,
        *,
        backend: SherpaZipformerStreamingBackend,
        session_id: str,
        sample_rate: int = 16000,
        start_sample: int = 0,
    ) -> None:
        if not isinstance(session_id, str) or not session_id.strip():
            raise ValueError("session_id must be a non-empty string.")
        sr = validate_sample_rate(sample_rate)
        if isinstance(start_sample, bool) or not isinstance(start_sample, (int, np.integer)) or int(start_sample) < 0:
            raise ValueError(f"start_sample must be a non-negative integer, got {start_sample!r}.")

        self._backend = backend
        self._session_id = session_id.strip()
        self._sample_rate = sr
        self._start_sample = int(start_sample)
        self._next_sample_index = int(start_sample)
        self._total_source_samples = 0
        self._total_model_samples = 0
        self._sequence_number = 0
        self._revision = 0
        self._decode_step_count = 0
        self._current_text = ""
        self._state = StreamingSessionState.ACTIVE
        self._final_result: StreamingASRFinalResult | None = None
        self._last_error: BaseException | None = None
        self._lock = threading.RLock()

        self._resampler: StatefulResampler8kTo16k | None = (
            StatefulResampler8kTo16k() if sr == 8000 else None
        )
        self._stream: Any | None = self._backend._create_raw_stream()

    # ------------------------------------------------------------------
    # Properties
    # ------------------------------------------------------------------

    @property
    def session_id(self) -> str:
        return self._session_id

    @property
    def sample_rate(self) -> int:
        return self._sample_rate

    @property
    def state(self) -> StreamingSessionState:
        return self._state

    @property
    def is_finalized(self) -> bool:
        return self._state == StreamingSessionState.FINALIZED

    @property
    def is_closed(self) -> bool:
        return self._state == StreamingSessionState.CLOSED

    @property
    def start_sample(self) -> int:
        return self._start_sample

    @property
    def next_sample_index(self) -> int:
        return self._next_sample_index

    @property
    def total_source_samples(self) -> int:
        return self._total_source_samples

    @property
    def total_model_samples(self) -> int:
        return self._total_model_samples

    @property
    def sequence_number(self) -> int:
        return self._sequence_number

    @property
    def revision(self) -> int:
        return self._revision

    @property
    def decode_step_count(self) -> int:
        """Total number of ``recognizer.decode_stream(stream)`` invocations in this session."""
        return self._decode_step_count

    @property
    def stream_start_time_s(self) -> float:
        return self._start_sample / float(self._sample_rate)

    @property
    def processed_duration_s(self) -> float:
        return self._total_source_samples / float(self._sample_rate)

    @property
    def last_error(self) -> BaseException | None:
        return self._last_error

    # ------------------------------------------------------------------
    # Internal Helpers
    # ------------------------------------------------------------------

    def _ensure_not_closed(self) -> None:
        if self._state == StreamingSessionState.CLOSED or self._stream is None:
            raise ASRBackendClosedError(
                f"Streaming ASR session '{self._session_id}' is closed."
            )
        if self._backend.is_closed:
            raise ASRBackendClosedError(
                f"Parent streaming backend '{self._backend.backend_name}' is closed."
            )

    def _build_partial_result(self) -> StreamingASRPartialResult:
        return StreamingASRPartialResult(
            session_id=self._session_id,
            text=self._current_text,
            is_final=False,
            sequence_number=self._sequence_number,
            revision=self._revision,
            sample_rate=self._sample_rate,
            start_sample=self._start_sample,
            next_sample_index=self._next_sample_index,
            total_source_samples=self._total_source_samples,
            total_model_samples=self._total_model_samples,
            stream_start_time_s=self.stream_start_time_s,
            processed_duration_s=self.processed_duration_s,
            profile_name=self._backend.profile.value,
            backend_name=self._backend.backend_name,
        )

    # ------------------------------------------------------------------
    # Public Session Lifecycle Methods
    # ------------------------------------------------------------------

    def accept_audio_chunk(
        self,
        chunk: np.ndarray,
        *,
        sample_rate: int | None = None,
        first_sample_index: int | None = None,
    ) -> StreamingASRPartialResult:
        """Accept one mono float32 chunk, decode ready frames, and return the current partial snapshot."""
        with self._lock:
            self._ensure_not_closed()
            if self._state == StreamingSessionState.FINALIZED:
                raise ASRStreamSessionStateError(
                    f"Cannot call accept_audio_chunk() on finalized session '{self._session_id}'; "
                    "call reset() or create a new session."
                )
            if self._state == StreamingSessionState.ERRORED:
                raise ASRStreamSessionStateError(
                    f"Session '{self._session_id}' is in ERRORED state due to a prior runtime failure; "
                    "call reset() or close()."
                )

            if sample_rate is not None:
                sr = validate_sample_rate(sample_rate)
                if sr != self._sample_rate:
                    raise ValueError(
                        f"Cannot change sample_rate within active session '{self._session_id}': "
                        f"session sample_rate={self._sample_rate}, got chunk sample_rate={sr}."
                    )

            if first_sample_index is not None:
                if (
                    isinstance(first_sample_index, bool)
                    or not isinstance(first_sample_index, (int, np.integer))
                ):
                    raise TypeError(
                        f"first_sample_index must be an integer, got {type(first_sample_index).__name__}."
                    )
                idx = int(first_sample_index)
                if idx < 0:
                    raise ValueError(f"first_sample_index must be >= 0, got {idx}.")
                if idx != self._next_sample_index:
                    raise SampleDiscontinuityError(expected=self._next_sample_index, received=idx)

            raw = validate_streaming_chunk_array(chunk, allow_empty=True)
            if raw.size == 0:
                return self._build_partial_result()

            if self._sample_rate == MODEL_TARGET_SAMPLE_RATE:
                chunk_16k = np.array(raw, dtype=np.float32, copy=True, order="C")
            else:
                assert self._resampler is not None
                chunk_16k = self._resampler.process_chunk(raw)

            try:
                if chunk_16k.size > 0:
                    self._backend._stream_accept_waveform(
                        self._stream, self._backend.config.sample_rate, chunk_16k
                    )
                    self._decode_step_count += self._backend._decode_ready_steps(self._stream)
                new_text = self._backend._read_stream_text(self._stream)
            except ASRBackendError as exc:
                self._state = StreamingSessionState.ERRORED
                self._last_error = exc
                raise
            except Exception as exc:
                self._state = StreamingSessionState.ERRORED
                self._last_error = exc
                raise ASRBackendInferenceError(
                    f"sherpa-onnx streaming inference failed in session '{self._session_id}': {exc}"
                ) from exc

            n_src = int(raw.shape[0])
            self._total_source_samples += n_src
            self._next_sample_index += n_src
            self._total_model_samples += int(chunk_16k.shape[0])
            self._sequence_number += 1

            if new_text != self._current_text:
                self._revision += 1
                self._current_text = new_text

            return self._build_partial_result()

    # Alias matching 7C.0 blueprint shorthand
    accept_audio = accept_audio_chunk

    def get_partial_result(self) -> StreamingASRPartialResult:
        """Return the current partial hypothesis snapshot without feeding new audio."""
        with self._lock:
            self._ensure_not_closed()
            if self._state == StreamingSessionState.ERRORED:
                raise ASRStreamSessionStateError(
                    f"Session '{self._session_id}' is in ERRORED state; cannot read partial result."
                )
            return self._build_partial_result()

    # Alias matching 7C.0 blueprint shorthand
    get_partial = get_partial_result

    def finalize(self) -> StreamingASRFinalResult:
        """Flush resampler and model lookahead tail, decode remaining frames, and return final result.

        Repeated calls to :meth:`finalize` while in ``FINALIZED`` state are idempotent
        and return the cached :class:`StreamingASRFinalResult` without re-feeding tail
        padding or re-running inference.
        """
        with self._lock:
            self._ensure_not_closed()
            if self._state == StreamingSessionState.ERRORED:
                raise ASRStreamSessionStateError(
                    f"Cannot finalize session '{self._session_id}' in ERRORED state."
                )
            if self._state == StreamingSessionState.FINALIZED and self._final_result is not None:
                return self._final_result

            try:
                # 1. Flush any remaining lookahead samples in the 8 kHz -> 16 kHz stateful resampler
                if self._resampler is not None:
                    resampler_tail_16k = self._resampler.flush()
                    if resampler_tail_16k.size > 0:
                        self._backend._stream_accept_waveform(
                            self._stream, self._backend.config.sample_rate, resampler_tail_16k
                        )
                        self._total_model_samples += int(resampler_tail_16k.shape[0])
                        self._decode_step_count += self._backend._decode_ready_steps(self._stream)

                # 2. Push synthetic tail padding so the final chunk + 130 ms lookahead flush completely
                #    (excluded from _total_source_samples and _total_model_samples so timeline stays exact)
                tail_pad_s = float(self._backend.config.tail_pad_s or 0.0)
                tail_pad_samples = int(round(self._backend.config.sample_rate * tail_pad_s))
                if tail_pad_samples > 0:
                    tail_pad = np.zeros(tail_pad_samples, dtype=np.float32)
                    self._backend._stream_accept_waveform(
                        self._stream, self._backend.config.sample_rate, tail_pad
                    )

                # 3. Signal end-of-utterance to sherpa-onnx stream and decode all remaining ready frames
                self._backend._stream_input_finished(self._stream)
                self._decode_step_count += self._backend._decode_ready_steps(self._stream)

                # 4. Retrieve finalized text
                final_text = self._backend._read_stream_text(self._stream)
            except ASRBackendError as exc:
                self._state = StreamingSessionState.ERRORED
                self._last_error = exc
                raise
            except Exception as exc:
                self._state = StreamingSessionState.ERRORED
                self._last_error = exc
                raise ASRBackendInferenceError(
                    f"sherpa-onnx finalization failed in session '{self._session_id}': {exc}"
                ) from exc

            if final_text != self._current_text:
                self._revision += 1
                self._current_text = final_text

            end_sample = self._start_sample + self._total_source_samples
            stream_start_s = self._start_sample / float(self._sample_rate)
            stream_end_s = end_sample / float(self._sample_rate)
            proc_dur_s = self._total_source_samples / float(self._sample_rate)

            self._final_result = StreamingASRFinalResult(
                session_id=self._session_id,
                text=self._current_text,
                is_final=True,
                sequence_number=self._sequence_number,
                revision=self._revision,
                sample_rate=self._sample_rate,
                start_sample=self._start_sample,
                end_sample=end_sample,
                total_source_samples=self._total_source_samples,
                total_model_samples=self._total_model_samples,
                stream_start_time_s=stream_start_s,
                stream_end_time_s=stream_end_s,
                processed_duration_s=proc_dur_s,
                words=None,
                language="vi",
                profile_name=self._backend.profile.value,
                backend_name=self._backend.backend_name,
            )
            self._state = StreamingSessionState.FINALIZED
            return self._final_result

    def reset(
        self,
        *,
        sample_rate: int | None = None,
        start_sample: int = 0,
    ) -> None:
        """Reset session state and create a fresh ``OnlineStream`` for a new independent utterance."""
        with self._lock:
            self._ensure_not_closed()
            new_sr = self._sample_rate if sample_rate is None else validate_sample_rate(sample_rate)
            if (
                isinstance(start_sample, bool)
                or not isinstance(start_sample, (int, np.integer))
                or int(start_sample) < 0
            ):
                raise ValueError(f"start_sample must be a non-negative integer, got {start_sample!r}.")

            new_stream = self._backend._create_raw_stream()
            self._stream = new_stream
            self._sample_rate = new_sr
            self._start_sample = int(start_sample)
            self._next_sample_index = int(start_sample)
            self._total_source_samples = 0
            self._total_model_samples = 0
            self._sequence_number = 0
            self._revision = 0
            self._decode_step_count = 0
            self._current_text = ""
            self._final_result = None
            self._last_error = None
            self._resampler = StatefulResampler8kTo16k() if new_sr == 8000 else None
            self._state = StreamingSessionState.ACTIVE

    def close(self) -> None:
        """Release the underlying ``OnlineStream`` and mark this session closed."""
        with self._lock:
            if self._state == StreamingSessionState.CLOSED:
                return
            self._state = StreamingSessionState.CLOSED
            self._stream = None
            self._resampler = None
            self._backend._unregister_session(self._session_id)

    def __enter__(self) -> SherpaZipformerStreamingSession:
        self._ensure_not_closed()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()


class SherpaZipformerStreamingBackend:
    """Production native streaming ASR backend for ``hynt/Zipformer-30M-RNNT-Streaming-6000h`` (`S01`).

    Conforms to :class:`~meeting_audio.asr.streaming_protocol.StreamingASRBackendProtocol`.
    """

    def __init__(
        self,
        config: StreamingASRConfig | None = None,
        *,
        recognizer_factory: Callable[..., Any] | None = None,
        **config_overrides: Any,
    ) -> None:
        if config is not None and config_overrides:
            raise ValueError("Provide either 'config' or keyword overrides, not both.")
        self._config = config if config is not None else StreamingASRConfig(**config_overrides)
        self._profile = StreamingChunkProfile.from_value(self._config.profile)
        self._spec = STREAMING_PROFILE_SPECS[self._profile]
        self._backend_name = self._config.backend_name or self._profile.value
        self._artifact_metadata = resolve_sherpa_streaming_model_paths(self._config)

        init_kwargs: dict[str, Any] = {
            "tokens": str(self._artifact_metadata.tokens_path),
            "encoder": str(self._artifact_metadata.encoder_path),
            "decoder": str(self._artifact_metadata.decoder_path),
            "joiner": str(self._artifact_metadata.joiner_path),
            "num_threads": self._config.num_threads,
            "sample_rate": self._config.sample_rate,
            "feature_dim": self._config.feature_dim,
            "decoding_method": self._config.decoding_method,
            "blank_penalty": self._config.blank_penalty,
            "provider": self._config.provider,
        }
        self._init_kwargs = init_kwargs

        factory = recognizer_factory or _default_online_transducer_factory
        try:
            recognizer = factory(**init_kwargs)
        except ASRBackendInitializationError:
            raise
        except Exception as exc:
            raise ASRBackendInitializationError(
                f"Failed to initialize sherpa-onnx OnlineRecognizer for "
                f"{self._profile.value}: {exc}"
            ) from exc

        for req_attr in ("create_stream", "is_ready", "decode_stream", "get_result"):
            if recognizer is None or not hasattr(recognizer, req_attr):
                raise ASRBackendInitializationError(
                    f"Online recognizer factory returned an object missing '{req_attr}'."
                )

        self._recognizer: Any | None = recognizer
        self._is_closed: bool = False
        self._lock = threading.RLock()
        self._active_sessions: dict[str, SherpaZipformerStreamingSession] = {}

    @property
    def backend_name(self) -> str:
        return self._backend_name

    @property
    def profile(self) -> StreamingChunkProfile:
        return self._profile

    @property
    def profile_spec(self) -> StreamingChunkProfileSpec:
        return self._spec

    @property
    def config(self) -> StreamingASRConfig:
        return self._config

    @property
    def artifact_metadata(self) -> StreamingArtifactMetadata:
        return self._artifact_metadata

    @property
    def recognizer_init_kwargs(self) -> Mapping[str, Any]:
        return dict(self._init_kwargs)

    @property
    def license_info(self) -> BackendLicenseInfo:
        return _S01_STREAMING_LICENSE

    @property
    def is_closed(self) -> bool:
        return self._is_closed

    @property
    def active_session_count(self) -> int:
        with self._lock:
            return len(self._active_sessions)

    def _stream_accept_waveform(self, stream: Any, sample_rate: int, waveform: np.ndarray) -> None:
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot feed audio to stream on closed streaming backend '{self._backend_name}'."
                )
            stream.accept_waveform(sample_rate, waveform)

    def _stream_input_finished(self, stream: Any) -> None:
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot finish stream on closed streaming backend '{self._backend_name}'."
                )
            stream.input_finished()

    def _create_raw_stream(self) -> Any:
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot create stream on closed streaming backend '{self._backend_name}'."
                )
            try:
                return self._recognizer.create_stream()
            except Exception as exc:
                raise ASRBackendInferenceError(
                    f"sherpa-onnx OnlineRecognizer.create_stream() failed on '{self._backend_name}': {exc}"
                ) from exc

    def _decode_ready_steps(self, stream: Any) -> int:
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot decode stream on closed streaming backend '{self._backend_name}'."
                )
            steps = 0
            while self._recognizer.is_ready(stream):
                self._recognizer.decode_stream(stream)
                steps += 1
            return steps

    def _read_stream_text(self, stream: Any) -> str:
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot read stream result on closed streaming backend '{self._backend_name}'."
                )
            raw_res = self._recognizer.get_result(stream)
            return _extract_online_text(raw_res)

    def _unregister_session(self, session_id: str) -> None:
        with self._lock:
            self._active_sessions.pop(session_id, None)

    def create_session(
        self,
        *,
        session_id: str | None = None,
        sample_rate: int = 16000,
        start_sample: int = 0,
    ) -> SherpaZipformerStreamingSession:
        """Create and register a new isolated :class:`SherpaZipformerStreamingSession`."""
        with self._lock:
            if self._is_closed or self._recognizer is None:
                raise ASRBackendClosedError(
                    f"Cannot call create_session() on closed streaming backend '{self._backend_name}'."
                )
            resolved_id = session_id if session_id is not None else f"stream-{uuid.uuid4().hex[:12]}"
            if resolved_id in self._active_sessions:
                raise ValueError(
                    f"An active streaming session with session_id={resolved_id!r} already exists."
                )
            session = SherpaZipformerStreamingSession(
                backend=self,
                session_id=resolved_id,
                sample_rate=sample_rate,
                start_sample=start_sample,
            )
            self._active_sessions[resolved_id] = session
            return session

    def close(self) -> None:
        """Close all active sessions, release the underlying recognizer, and mark backend closed."""
        with self._lock:
            if self._is_closed:
                return
            self._is_closed = True
            sessions = list(self._active_sessions.values())
            self._active_sessions.clear()
            self._recognizer = None

        for sess in sessions:
            try:
                sess.close()
            except Exception:
                pass

    def __enter__(self) -> SherpaZipformerStreamingBackend:
        if self._is_closed:
            raise ASRBackendClosedError(f"Streaming backend '{self._backend_name}' is already closed.")
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()
