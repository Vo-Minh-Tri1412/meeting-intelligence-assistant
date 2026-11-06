"""Additive data contracts for Track 1 Native Streaming ASR (Checkpoint 7C.2).

Preserves existing Phase 7A offline contracts (:mod:`meeting_audio.asr.contracts` and
:mod:`meeting_audio.asr.protocol`) untouched while providing explicit stateful streaming
types for ``hynt/Zipformer-30M-RNNT-Streaming-6000h`` (`S01`).

Transcript Snapshot Semantics:
    - Both :class:`StreamingASRPartialResult` and :class:`StreamingASRFinalResult`
      carry the **full current utterance hypothesis snapshot** in ``text``,
      NOT a delta since the previous call. Callers must NOT concatenate
      successive ``partial.text`` strings.
    - ``sequence_number`` increments monotonically on each audio chunk accepted.
    - ``revision`` increments monotonically only when the stripped transcript
      text changes compared to the prior snapshot.
    - ``words`` on :class:`StreamingASRFinalResult` defaults to ``None``
      (Condition C-04: no fabricated word-level timestamps).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Mapping

import numpy as np

from meeting_audio.asr.audio_utils import MODEL_TARGET_SAMPLE_RATE
from meeting_audio.asr.contracts import (
    ASRResult,
    ProjectedASRResult,
    ProjectedWordResult,
    WordResult,
)
from meeting_audio.vad.pipeline.contracts import validate_sample_rate


class StreamingChunkProfile(str, Enum):
    """Approved causal Zipformer2 ONNX streaming chunk profiles."""

    CHUNK32 = "S01_STREAM_CHUNK32_T4"
    CHUNK16 = "S01_STREAM_CHUNK16_T4"

    @classmethod
    def from_value(cls, value: object) -> StreamingChunkProfile:
        if isinstance(value, cls):
            return value
        if isinstance(value, str):
            norm = value.strip().upper()
            aliases = {
                "S01_STREAM_CHUNK32_T4": cls.CHUNK32,
                "S01_STREAM_CHUNK32": cls.CHUNK32,
                "CHUNK32": cls.CHUNK32,
                "CHUNK-32": cls.CHUNK32,
                "32": cls.CHUNK32,
                "S01_STREAM_CHUNK16_T4": cls.CHUNK16,
                "S01_STREAM_CHUNK16": cls.CHUNK16,
                "CHUNK16": cls.CHUNK16,
                "CHUNK-16": cls.CHUNK16,
                "16": cls.CHUNK16,
            }
            if norm in aliases:
                return aliases[norm]
        raise ValueError(
            f"Unsupported streaming chunk profile {value!r}. "
            f"Supported profiles: {[p.value for p in cls]}"
        )


@dataclass(frozen=True, slots=True)
class StreamingChunkProfileSpec:
    """Verified architectural and ONNX artifact specification for a streaming chunk profile."""

    profile: StreamingChunkProfile
    chunk_tag: int
    decode_chunk_len_frames: int
    input_window_T_frames: int
    pad_length_frames: int
    left_context_len_str: str
    nominal_chunk_ms: float
    right_context_ms: float
    default_tail_pad_s: float
    relative_subdir: str
    encoder_filename: str
    decoder_filename: str
    joiner_filename: str
    tokens_filename: str
    expected_encoder_sha256_prefix: str
    expected_decoder_sha256_prefix: str
    expected_joiner_sha256_prefix: str
    weight_precision: str
    io_tensor_precision: str
    role: str


STREAMING_PROFILE_SPECS: Mapping[StreamingChunkProfile, StreamingChunkProfileSpec] = {
    StreamingChunkProfile.CHUNK32: StreamingChunkProfileSpec(
        profile=StreamingChunkProfile.CHUNK32,
        chunk_tag=32,
        decode_chunk_len_frames=64,
        input_window_T_frames=77,
        pad_length_frames=13,
        left_context_len_str="128,64,32,16,32,64",
        nominal_chunk_ms=640.0,
        right_context_ms=130.0,
        default_tail_pad_s=0.82,  # (77 * 0.01) + 0.05 s matching Round 1 benchmark
        relative_subdir="S01_Zipformer_30M/streaming",
        encoder_filename="encoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx",
        decoder_filename="decoder-epoch-31-avg-11-chunk-32-left-128.fp16.onnx",
        joiner_filename="joiner-epoch-31-avg-11-chunk-32-left-128.fp16.onnx",
        tokens_filename="config.json",
        expected_encoder_sha256_prefix="49577079b22ace4a",
        expected_decoder_sha256_prefix="12274189a3ef6389",
        expected_joiner_sha256_prefix="54f469ec6841deca",
        weight_precision="fp16",
        io_tensor_precision="float32",
        role="Balanced primary streaming profile (640 ms chunk, 130 ms lookahead)",
    ),
    StreamingChunkProfile.CHUNK16: StreamingChunkProfileSpec(
        profile=StreamingChunkProfile.CHUNK16,
        chunk_tag=16,
        decode_chunk_len_frames=32,
        input_window_T_frames=45,
        pad_length_frames=13,
        left_context_len_str="128,64,32,16,32,64",
        nominal_chunk_ms=320.0,
        right_context_ms=130.0,
        default_tail_pad_s=0.50,  # (45 * 0.01) + 0.05 s matching Round 1 benchmark
        relative_subdir="S01_Zipformer_30M/streaming",
        encoder_filename="encoder-epoch-31-avg-11-chunk-16-left-128.fp16.onnx",
        decoder_filename="decoder-epoch-31-avg-11-chunk-16-left-128.fp16.onnx",
        joiner_filename="joiner-epoch-31-avg-11-chunk-16-left-128.fp16.onnx",
        tokens_filename="config.json",
        expected_encoder_sha256_prefix="c15ee636e2f89ce8",
        expected_decoder_sha256_prefix="12274189a3ef6389",
        expected_joiner_sha256_prefix="54f469ec6841deca",
        weight_precision="fp16",
        io_tensor_precision="float32",
        role="Low-latency secondary streaming profile (320 ms chunk, 130 ms lookahead)",
    ),
}


class StreamingSessionState(str, Enum):
    """Explicit lifecycle states of a native streaming ASR session."""

    ACTIVE = "active"
    FINALIZED = "finalized"
    CLOSED = "closed"
    ERRORED = "errored"


@dataclass(frozen=True, slots=True)
class StreamingArtifactMetadata:
    """Verified filesystem paths, sizes, checksums, and precision metadata for S01 streaming artifacts."""

    profile: StreamingChunkProfile
    chunk_tag: int
    nominal_chunk_ms: float
    right_context_ms: float
    model_dir: Path
    encoder_path: Path
    decoder_path: Path
    joiner_path: Path
    tokens_path: Path
    encoder_size_bytes: int
    decoder_size_bytes: int
    joiner_size_bytes: int
    tokens_size_bytes: int
    encoder_sha256_prefix: str
    decoder_sha256_prefix: str
    joiner_sha256_prefix: str
    weight_precision: str
    io_tensor_precision: str
    matches_round1_benchmark_artifacts: bool
    provenance_note: str


@dataclass(frozen=True, slots=True)
class StreamingASRConfig:
    """Configuration for :class:`~meeting_audio.asr.backends.sherpa_streaming.SherpaZipformerStreamingBackend`.

    Notes:
        - ``profile`` selects the exported ONNX triplet at backend initialization
          (``CHUNK32`` default balanced primary, or ``CHUNK16`` low-latency).
        - ``num_threads`` defaults to ``1`` as an initial profile from isolated
          benchmarks (not a proven multi-component concurrency optimum; full
          concurrent load evaluation is assigned to 7C.3/7C.5).
        - ``blank_penalty`` defaults to ``0.0`` and remains configurable (e.g., ``0.25``).
    """

    profile: StreamingChunkProfile | str = StreamingChunkProfile.CHUNK32
    model_dir: str | Path | None = None
    models_root: str | Path | None = None
    encoder_path: str | Path | None = None
    decoder_path: str | Path | None = None
    joiner_path: str | Path | None = None
    tokens_path: str | Path | None = None
    num_threads: int = 1
    blank_penalty: float = 0.0
    decoding_method: str = "greedy_search"
    tail_pad_s: float | None = None
    sample_rate: int = MODEL_TARGET_SAMPLE_RATE
    feature_dim: int = 80
    provider: str = "cpu"
    backend_name: str | None = None

    def __post_init__(self) -> None:
        parsed_profile = StreamingChunkProfile.from_value(self.profile)
        object.__setattr__(self, "profile", parsed_profile)
        spec = STREAMING_PROFILE_SPECS[parsed_profile]

        if isinstance(self.num_threads, bool) or not isinstance(self.num_threads, int) or self.num_threads < 1:
            raise ValueError(f"num_threads must be a positive integer >= 1, got {self.num_threads!r}.")

        if isinstance(self.blank_penalty, bool) or not isinstance(
            self.blank_penalty, (int, float, np.integer, np.floating)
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

        if self.tail_pad_s is None:
            resolved_tail = spec.default_tail_pad_s
        else:
            if isinstance(self.tail_pad_s, bool) or not isinstance(
                self.tail_pad_s, (int, float, np.integer, np.floating)
            ):
                raise TypeError("tail_pad_s must be a real number in seconds or None.")
            resolved_tail = float(self.tail_pad_s)
            if not math.isfinite(resolved_tail) or resolved_tail < 0.0:
                raise ValueError(f"tail_pad_s must be a finite non-negative float, got {resolved_tail}.")
        object.__setattr__(self, "tail_pad_s", resolved_tail)

        if self.sample_rate != MODEL_TARGET_SAMPLE_RATE:
            raise ValueError(
                f"StreamingASRConfig model sample_rate must be {MODEL_TARGET_SAMPLE_RATE}, "
                f"got {self.sample_rate}."
            )
        if isinstance(self.feature_dim, bool) or not isinstance(self.feature_dim, int) or self.feature_dim <= 0:
            raise ValueError(f"feature_dim must be a positive integer, got {self.feature_dim!r}.")
        if not isinstance(self.provider, str) or not self.provider.strip():
            raise ValueError("provider must be a non-empty string.")


@dataclass(frozen=True, slots=True)
class StreamingASRPartialResult:
    """Full current utterance hypothesis snapshot emitted during active streaming."""

    session_id: str
    text: str
    is_final: bool = False
    sequence_number: int = 0
    revision: int = 0
    sample_rate: int = 16000
    start_sample: int = 0
    next_sample_index: int = 0
    total_source_samples: int = 0
    total_model_samples: int = 0
    stream_start_time_s: float = 0.0
    processed_duration_s: float = 0.0
    profile_name: str = ""
    backend_name: str = ""

    def __post_init__(self) -> None:
        if not isinstance(self.session_id, str) or not self.session_id.strip():
            raise ValueError("session_id must be a non-empty string.")
        if not isinstance(self.text, str):
            raise TypeError("text must be a string.")
        if self.is_final is not False:
            raise ValueError("StreamingASRPartialResult.is_final must be False.")
        validate_sample_rate(self.sample_rate)
        for name in (
            "sequence_number",
            "revision",
            "start_sample",
            "next_sample_index",
            "total_source_samples",
            "total_model_samples",
        ):
            val = getattr(self, name)
            if isinstance(val, bool) or not isinstance(val, (int, np.integer)) or int(val) < 0:
                raise ValueError(f"{name} must be a non-negative integer, got {val!r}.")
            object.__setattr__(self, name, int(val))
        if self.next_sample_index != self.start_sample + self.total_source_samples:
            raise ValueError(
                f"next_sample_index ({self.next_sample_index}) must equal "
                f"start_sample + total_source_samples ({self.start_sample + self.total_source_samples})."
            )
        for fname in ("stream_start_time_s", "processed_duration_s"):
            fval = float(getattr(self, fname))
            if not math.isfinite(fval) or fval < 0.0:
                raise ValueError(f"{fname} must be a finite non-negative float, got {fval}.")
            object.__setattr__(self, fname, fval)


@dataclass(frozen=True, slots=True)
class StreamingASRFinalResult:
    """Finalized utterance hypothesis emitted when a streaming session finishes."""

    session_id: str
    text: str
    is_final: bool = True
    sequence_number: int = 0
    revision: int = 0
    sample_rate: int = 16000
    start_sample: int = 0
    end_sample: int = 0
    total_source_samples: int = 0
    total_model_samples: int = 0
    stream_start_time_s: float = 0.0
    stream_end_time_s: float = 0.0
    processed_duration_s: float = 0.0
    words: tuple[WordResult, ...] | None = None
    language: str | None = "vi"
    profile_name: str = ""
    backend_name: str = ""

    def __post_init__(self) -> None:
        if not isinstance(self.session_id, str) or not self.session_id.strip():
            raise ValueError("session_id must be a non-empty string.")
        if not isinstance(self.text, str):
            raise TypeError("text must be a string.")
        if self.is_final is not True:
            raise ValueError("StreamingASRFinalResult.is_final must be True.")
        validate_sample_rate(self.sample_rate)
        for name in (
            "sequence_number",
            "revision",
            "start_sample",
            "end_sample",
            "total_source_samples",
            "total_model_samples",
        ):
            val = getattr(self, name)
            if isinstance(val, bool) or not isinstance(val, (int, np.integer)) or int(val) < 0:
                raise ValueError(f"{name} must be a non-negative integer, got {val!r}.")
            object.__setattr__(self, name, int(val))
        if self.end_sample != self.start_sample + self.total_source_samples:
            raise ValueError(
                f"end_sample ({self.end_sample}) must equal "
                f"start_sample + total_source_samples ({self.start_sample + self.total_source_samples})."
            )
        for fname in ("stream_start_time_s", "stream_end_time_s", "processed_duration_s"):
            fval = float(getattr(self, fname))
            if not math.isfinite(fval) or fval < 0.0:
                raise ValueError(f"{fname} must be a finite non-negative float, got {fval}.")
            object.__setattr__(self, fname, fval)

        if self.words is not None:
            if not isinstance(self.words, (tuple, list)):
                raise TypeError("words must be a sequence of WordResult or None.")
            for w in self.words:
                if not isinstance(w, WordResult):
                    raise TypeError("each element in words must be a WordResult.")
            object.__setattr__(self, "words", tuple(self.words))

    @property
    def has_word_timestamps(self) -> bool:
        return self.words is not None and len(self.words) > 0 and all(w.start_s is not None for w in self.words)

    def to_asr_result(self, segment_id: int = 0) -> ASRResult:
        """Convert this finalized streaming result into a standard :class:`~meeting_audio.asr.contracts.ASRResult`.

        Enables direct downstream consumption by :class:`~meeting_audio.asr.projector.ASRResultProjector`
        when paired with a :class:`~meeting_audio.vad.pipeline.asr_contracts.SpeechSegmentAudio`.
        """
        return ASRResult(
            segment_id=segment_id,
            text=self.text,
            words=self.words,
            language=self.language,
            backend_name=self.backend_name,
        )

    def to_projected_asr_result(
        self,
        segment_id: int = 0,
        *,
        speech_start_time_s: float | None = None,
        speech_end_time_s: float | None = None,
    ) -> ProjectedASRResult:
        """Project this finalized utterance onto the session timeline ``[stream_start_time_s, stream_end_time_s)``.

        Requires ``total_source_samples > 0`` so ``stream_end_time_s > stream_start_time_s``.
        """
        if self.total_source_samples <= 0 or self.stream_end_time_s <= self.stream_start_time_s:
            raise ValueError(
                "Cannot construct ProjectedASRResult from a zero-duration streaming session "
                f"(stream_start_time_s={self.stream_start_time_s}, stream_end_time_s={self.stream_end_time_s})."
            )
        projected_words: tuple[ProjectedWordResult, ...] | None = None
        if self.words is not None:
            pw_list: list[ProjectedWordResult] = []
            for w in self.words:
                if w.start_s is None and w.end_s is None:
                    pw_list.append(
                        ProjectedWordResult(
                            text=w.text, start_s=None, end_s=None, confidence=w.confidence
                        )
                    )
                else:
                    assert w.start_s is not None and w.end_s is not None
                    if w.end_s > self.processed_duration_s:
                        raise ValueError(
                            f"Word end_s ({w.end_s}) exceeds processed_duration_s ({self.processed_duration_s})."
                        )
                    pw_list.append(
                        ProjectedWordResult(
                            text=w.text,
                            start_s=self.stream_start_time_s + w.start_s,
                            end_s=self.stream_start_time_s + w.end_s,
                            confidence=w.confidence,
                        )
                    )
            projected_words = tuple(pw_list)

        return ProjectedASRResult(
            segment_id=segment_id,
            text=self.text,
            words=projected_words,
            crop_start_time_s=self.stream_start_time_s,
            crop_end_time_s=self.stream_end_time_s,
            language=self.language,
            backend_name=self.backend_name,
            speech_start_time_s=(
                speech_start_time_s if speech_start_time_s is not None else self.stream_start_time_s
            ),
            speech_end_time_s=(
                speech_end_time_s if speech_end_time_s is not None else self.stream_end_time_s
            ),
        )
