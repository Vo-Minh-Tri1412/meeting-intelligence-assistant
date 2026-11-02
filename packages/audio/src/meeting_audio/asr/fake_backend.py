"""Deterministic fake ASR backend for contract and pipeline architecture testing."""

from __future__ import annotations

from typing import Mapping

from meeting_audio.asr.contracts import ASRRequest, ASRResult, WordResult


class FakeASRBackend:
    """Mock ASR backend conforming to ASRBackendProtocol without neural network dependencies."""

    def __init__(
        self,
        responses: Mapping[int, ASRResult] | None = None,
        *,
        default_text: str = "xin chào",
        with_words: bool = True,
        backend_name: str = "fake_backend",
    ) -> None:
        self._responses = dict(responses) if responses is not None else {}
        self._default_text = default_text
        self._with_words = with_words
        self._backend_name = backend_name
        self.recorded_requests: list[ASRRequest] = []

    @property
    def backend_name(self) -> str:
        return self._backend_name

    def set_response(self, segment_id: int, result: ASRResult) -> None:
        self._responses[segment_id] = result

    def transcribe(self, request: ASRRequest) -> ASRResult:
        if not isinstance(request, ASRRequest):
            raise TypeError("request must be an instance of ASRRequest")

        self.recorded_requests.append(request)
        seg = request.segment_audio
        seg_id = int(seg.segment_id)

        if seg_id in self._responses:
            preset = self._responses[seg_id]
            # Ensure returned result matches request segment_id
            if preset.segment_id != seg_id:
                return ASRResult(
                    segment_id=seg_id,
                    text=preset.text,
                    words=preset.words,
                    language=preset.language or request.language,
                    backend_name=preset.backend_name or self._backend_name,
                )
            return preset

        text = self._default_text
        words: tuple[WordResult, ...] | None = None

        if self._with_words:
            tokens = text.split()
            duration = float(seg.duration_s)
            n_tokens = len(tokens)
            if n_tokens > 0:
                # Distribute words safely within the crop duration
                # Leave 10% margin at start and end
                start_margin = duration * 0.1
                usable_duration = duration * 0.8
                step = usable_duration / n_tokens
                word_list = []
                for i, tok in enumerate(tokens):
                    w_start = start_margin + i * step
                    w_end = w_start + step * 0.8
                    word_list.append(
                        WordResult(
                            text=tok,
                            start_s=round(w_start, 4),
                            end_s=round(w_end, 4),
                            confidence=0.95,
                        )
                    )
                words = tuple(word_list)

        return ASRResult(
            segment_id=seg_id,
            text=text,
            words=words,
            language=request.language or "vi",
            backend_name=self._backend_name,
        )
