"""Explicit, local-only CPU speaker model; no downloads or default activation."""

from __future__ import annotations

import hashlib
import importlib
from pathlib import Path

import numpy as np

from meeting_audio.adapters.diarization.embedding_extractors import (
    PretrainedSpeakerEmbeddingExtractor,
)


class SherpaOnnxSpeakerEmbeddingExtractor(PretrainedSpeakerEmbeddingExtractor):
    """Pinned ONNX weights behind the existing speaker embedding interface.

    The caller supplies model bytes and trusted expected SHA; runtime dependency
    must already be available. Default subwindow/policy/routing never changes.
    Minimum active speech1s is a conservative diagnostic floor, not a calibrated
    identity-confidence threshold; prefer2s windows for this ResNet34 recipe.
    """

    def __init__(self, model_path: str | Path, *, expected_sha256: str,
                 min_speech_ms: int = 1000, num_threads: int = 2):
        path = Path(model_path).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        if (len(expected_sha256) != 64
                or any(c not in '0123456789abcdefABCDEF' for c in expected_sha256)):
            raise ValueError('expected SHA-256 must be a full hexadecimal digest')
        with path.open('rb') as handle:
            digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        if digest != expected_sha256.lower():
            raise ValueError('speaker model SHA-256 mismatch')
        if min_speech_ms < 1000 or num_threads < 1:
            raise ValueError('neural extractor requires >=1000ms active speech and positive threads')
        runtime = importlib.import_module('sherpa_onnx')
        config = runtime.SpeakerEmbeddingExtractorConfig(
            model=str(path), provider='cpu', num_threads=num_threads, debug=False)
        if not config.validate():
            raise ValueError('speaker model runtime configuration invalid')
        self._runtime = runtime.SpeakerEmbeddingExtractor(config)
        self.model_path = path
        self.model_sha256 = digest
        self.runtime_version = getattr(runtime, '__version__', 'unknown')
        self.dimension = int(self._runtime.dim)
        if self.dimension < 2:
            raise ValueError('invalid model embedding dimension')
        self.inference_calls = 0
        super().__init__(model_name=path.name, min_speech_ms=min_speech_ms,
                         embed_fn=self._infer)

    @property
    def backend_kind(self) -> str:
        return 'sherpa_onnx_cpu'

    def _infer(self, samples: np.ndarray, sample_rate: int) -> np.ndarray:
        if sample_rate != 16000:
            raise ValueError('speaker model requires explicit mono16kHz input')
        stream = self._runtime.create_stream()
        stream.accept_waveform(sample_rate=sample_rate, waveform=samples)
        stream.input_finished()
        if not self._runtime.is_ready(stream):
            raise ValueError('speaker model stream is not ready')
        vector = np.asarray(self._runtime.compute(stream), dtype=np.float32)
        self.inference_calls += 1
        if vector.shape != (self.dimension,) or not np.all(np.isfinite(vector)):
            raise ValueError('speaker model returned invalid embedding')
        return vector  # Parent SpeakerEmbedding validates nonzero norm and L2-normalizes.
