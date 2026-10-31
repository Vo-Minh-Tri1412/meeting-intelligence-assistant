"""CPU fallback SpeechRecognizerPort adapter backed by quantized whisper.cpp."""

from __future__ import annotations

from typing import Any

import numpy as np

from meeting_audio.adapters.asr.faster_whisper import (
    AsrBackendCallable,
    _parse_backend_words,
)
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort


class WhisperCppRecognizer(SpeechRecognizerPort):
    """Lightweight CPU fallback ASR adapter using whisper.cpp bindings or injected backend."""

    def __init__(
        self,
        model_name: str = "base-q5_1",
        *,
        language: str = "vi",
        n_threads: int = 4,
        energy_floor: float = 1e-4,
        backend: AsrBackendCallable | None = None,
    ) -> None:
        self.model_name = model_name
        self.language = language
        self.n_threads = n_threads
        self.energy_floor = energy_floor
        self._backend = backend
        self._model: Any = None

    def _ensure_model(self) -> Any:
        if self._model is not None:
            return self._model
        try:
            from pywhispercpp.model import Model  # type: ignore[import-not-found]

            self._model = Model(self.model_name, n_threads=self.n_threads)
        except Exception:
            self._model = None
        return self._model

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        """Transcribe an AudioSlice on CPU into slice-relative WordResult tokens."""
        if audio_slice.num_samples == 0:
            return []

        rms = float(np.sqrt(np.mean(np.square(audio_slice.samples, dtype=np.float64))))
        if rms < self.energy_floor and self._backend is None:
            return []

        if self._backend is not None:
            raw_tokens = self._backend(audio_slice.samples, audio_slice.sample_rate)
            return _parse_backend_words(raw_tokens, audio_slice.duration_ms)

        model = self._ensure_model()
        if model is None:
            return []

        segments = model.transcribe(audio_slice.samples, language=self.language)
        raw_words: list[dict[str, Any]] = []
        for seg in segments:
            text = str(getattr(seg, "text", "")).strip()
            t0_s = float(getattr(seg, "t0", 0.0)) / 100.0
            t1_s = float(getattr(seg, "t1", 0.0)) / 100.0
            tokens = text.split()
            if not tokens:
                continue
            step = max((t1_s - t0_s) / len(tokens), 0.01)
            for idx, tok in enumerate(tokens):
                raw_words.append(
                    {
                        "word": tok,
                        "start": t0_s + idx * step,
                        "end": t0_s + (idx + 1) * step,
                        "probability": 0.85,
                    }
                )
        return _parse_backend_words(raw_words, audio_slice.duration_ms)
