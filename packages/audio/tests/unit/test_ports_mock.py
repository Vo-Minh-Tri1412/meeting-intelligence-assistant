"""Unit tests for abstract ports and their deterministic mock implementations.

Verifies that:
- Mock adapters satisfy the port contracts.
- SpeechRecognizerPort.transcribe returns list[WordResult].
- SpeakerDiarizerPort.diarize returns SpeakerResult.
- AudioSourcePort.stream_chunks yields bytes.
- Mocks produce deterministic, configurable output for test isolation.
"""

import numpy as np
import pytest

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.audio_source import AudioSourcePort
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort

# ---------------------------------------------------------------------------
# Mock implementations for test isolation
# ---------------------------------------------------------------------------

class MockSpeechRecognizer(SpeechRecognizerPort):
    """Deterministic mock ASR that returns pre-configured word results."""

    def __init__(self, words: list[WordResult] | None = None) -> None:
        self._words = words or []
        self.call_count = 0

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        self.call_count += 1
        return self._words


class MockSpeakerDiarizer(SpeakerDiarizerPort):
    """Deterministic mock diarizer that returns a pre-configured speaker result."""

    def __init__(self, speaker: SpeakerResult | None = None) -> None:
        self._speaker = speaker or SpeakerResult(speaker_id=None)
        self.call_count = 0

    async def diarize(self, audio_slice: AudioSlice) -> SpeakerResult:
        self.call_count += 1
        return self._speaker


class MockAudioSource(AudioSourcePort):
    """Deterministic mock audio source that yields pre-configured byte chunks."""

    def __init__(self, chunks: list[bytes] | None = None) -> None:
        self._chunks = chunks or []

    async def stream_chunks(self):
        for chunk in self._chunks:
            yield chunk


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_slice(duration_ms: int = 2000, sample_rate: int = 16000) -> AudioSlice:
    """Create a synthetic AudioSlice for testing."""
    num_samples = int(sample_rate * duration_ms / 1000)
    return AudioSlice(
        samples=np.zeros(num_samples, dtype=np.float32),
        sample_rate=sample_rate,
        start_ms=0,
        end_ms=duration_ms,
    )


# ---------------------------------------------------------------------------
# Tests: Port contract verification
# ---------------------------------------------------------------------------

class TestSpeechRecognizerPort:
    """Verify MockSpeechRecognizer satisfies SpeechRecognizerPort contract."""

    @pytest.mark.asyncio
    async def test_mock_is_subclass_of_port(self) -> None:
        assert issubclass(MockSpeechRecognizer, SpeechRecognizerPort)

    @pytest.mark.asyncio
    async def test_transcribe_returns_empty_list_by_default(self) -> None:
        recognizer = MockSpeechRecognizer()
        audio = _make_slice()
        result = await recognizer.transcribe(audio)
        assert result == []
        assert isinstance(result, list)

    @pytest.mark.asyncio
    async def test_transcribe_returns_configured_words(self) -> None:
        words = [
            WordResult(word="xin", start_ms=0, end_ms=200, confidence=0.95),
            WordResult(word="chào", start_ms=200, end_ms=500, confidence=0.90),
        ]
        recognizer = MockSpeechRecognizer(words=words)
        audio = _make_slice()
        result = await recognizer.transcribe(audio)
        assert result == words
        assert len(result) == 2
        assert result[0].word == "xin"
        assert result[1].word == "chào"

    @pytest.mark.asyncio
    async def test_transcribe_tracks_call_count(self) -> None:
        recognizer = MockSpeechRecognizer()
        audio = _make_slice()
        await recognizer.transcribe(audio)
        await recognizer.transcribe(audio)
        assert recognizer.call_count == 2

    @pytest.mark.asyncio
    async def test_transcribe_result_elements_are_word_result(self) -> None:
        words = [WordResult(word="test", start_ms=0, end_ms=100)]
        recognizer = MockSpeechRecognizer(words=words)
        audio = _make_slice()
        result = await recognizer.transcribe(audio)
        for word in result:
            assert isinstance(word, WordResult)


class TestSpeakerDiarizerPort:
    """Verify MockSpeakerDiarizer satisfies SpeakerDiarizerPort contract."""

    @pytest.mark.asyncio
    async def test_mock_is_subclass_of_port(self) -> None:
        assert issubclass(MockSpeakerDiarizer, SpeakerDiarizerPort)

    @pytest.mark.asyncio
    async def test_diarize_returns_none_speaker_by_default(self) -> None:
        diarizer = MockSpeakerDiarizer()
        audio = _make_slice()
        result = await diarizer.diarize(audio)
        assert isinstance(result, SpeakerResult)
        assert result.speaker_id is None

    @pytest.mark.asyncio
    async def test_diarize_returns_configured_speaker(self) -> None:
        speaker = SpeakerResult(speaker_id="speaker-A", confidence=0.88)
        diarizer = MockSpeakerDiarizer(speaker=speaker)
        audio = _make_slice()
        result = await diarizer.diarize(audio)
        assert result.speaker_id == "speaker-A"
        assert result.confidence == 0.88

    @pytest.mark.asyncio
    async def test_diarize_tracks_call_count(self) -> None:
        diarizer = MockSpeakerDiarizer()
        audio = _make_slice()
        await diarizer.diarize(audio)
        await diarizer.diarize(audio)
        await diarizer.diarize(audio)
        assert diarizer.call_count == 3

    @pytest.mark.asyncio
    async def test_diarize_result_is_speaker_result(self) -> None:
        diarizer = MockSpeakerDiarizer()
        audio = _make_slice()
        result = await diarizer.diarize(audio)
        assert isinstance(result, SpeakerResult)


class TestAudioSourcePort:
    """Verify MockAudioSource satisfies AudioSourcePort contract."""

    @pytest.mark.asyncio
    async def test_mock_is_subclass_of_port(self) -> None:
        assert issubclass(MockAudioSource, AudioSourcePort)

    @pytest.mark.asyncio
    async def test_stream_empty_source(self) -> None:
        source = MockAudioSource()
        chunks = []
        async for chunk in source.stream_chunks():
            chunks.append(chunk)
        assert chunks == []

    @pytest.mark.asyncio
    async def test_stream_yields_configured_chunks(self) -> None:
        data = [b"\x00" * 3200, b"\x01" * 3200, b"\x02" * 3200]
        source = MockAudioSource(chunks=data)
        received = []
        async for chunk in source.stream_chunks():
            received.append(chunk)
        assert received == data
        assert len(received) == 3

    @pytest.mark.asyncio
    async def test_stream_chunks_are_bytes(self) -> None:
        source = MockAudioSource(chunks=[b"\x00" * 100])
        async for chunk in source.stream_chunks():
            assert isinstance(chunk, bytes)


class TestPortCannotBeInstantiated:
    """Verify abstract ports cannot be instantiated directly."""

    def test_speech_recognizer_port_is_abstract(self) -> None:
        with pytest.raises(TypeError):
            SpeechRecognizerPort()  # type: ignore[abstract]

    def test_speaker_diarizer_port_is_abstract(self) -> None:
        with pytest.raises(TypeError):
            SpeakerDiarizerPort()  # type: ignore[abstract]

    def test_audio_source_port_is_abstract(self) -> None:
        with pytest.raises(TypeError):
            AudioSourcePort()  # type: ignore[abstract]
