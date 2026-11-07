"""Primary GPU/CUDA SpeechRecognizerPort adapter backed by Faster-Whisper (CTranslate2)."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Any

import numpy as np

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort

AsrBackendCallable = Callable[[np.ndarray, int], Iterable[dict[str, Any] | Any]]


def _parse_backend_words(
    raw_items: Iterable[dict[str, Any] | Any],
    slice_duration_ms: int,
) -> list[WordResult]:
    results: list[WordResult] = []
    for item in raw_items:
        if isinstance(item, WordResult):
            results.append(item)
            continue
        if isinstance(item, dict):
            text = str(item.get("word", "")).strip()
            start_s = float(item.get("start", 0.0))
            end_s = float(item.get("end", start_s))
            conf = float(item.get("probability", item.get("confidence", 1.0)))
        else:
            text = str(getattr(item, "word", "")).strip()
            start_s = float(getattr(item, "start", 0.0))
            end_s = float(getattr(item, "end", start_s))
            conf = float(getattr(item, "probability", getattr(item, "confidence", 1.0)))

        if not text:
            continue
        start_ms = max(0, min(round(start_s * 1_000.0), slice_duration_ms))
        end_ms = max(start_ms, min(round(end_s * 1_000.0), slice_duration_ms))
        conf_clamped = max(0.0, min(conf, 1.0))
        results.append(
            WordResult(
                word=text,
                start_ms=start_ms,
                end_ms=end_ms,
                confidence=conf_clamped,
            )
        )
    return results


class FasterWhisperRecognizer(SpeechRecognizerPort):
    """Faster-Whisper ASR adapter with lazy model loading and injectable test backend."""

    def __init__(
        self,
        model_name: str = "small",
        *,
        device: str = "cuda",
        compute_type: str = "float16",
        language: str = "vi",
        energy_floor: float = 1e-4,
        backend: AsrBackendCallable | None = None,
    ) -> None:
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.language = language
        self.energy_floor = energy_floor
        self._backend = backend
        self._model: Any = None

    def _ensure_model(self) -> Any:
        if self._model is not None:
            return self._model
        try:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]

            self._model = WhisperModel(
                self.model_name,
                device=self.device,
                compute_type=self.compute_type,
            )
        except Exception:
            self._model = None
        return self._model

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        """Transcribe an AudioSlice into slice-relative WordResult tokens."""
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

        segments, _info = model.transcribe(
            audio_slice.samples,
            language=self.language,
            word_timestamps=True,
        )
        words: list[Any] = []
        for seg in segments:
            seg_words = getattr(seg, "words", None) or []
            words.extend(seg_words)
        return _parse_backend_words(words, audio_slice.duration_ms)
