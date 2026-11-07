"""Opt-in cross-checkout integration; synthetic audio and a fake acoustic decoder.

Set MIA_VAD_ASR_SOURCE_ROOT to the existing VAD/ASR checkout. No model inference
or accuracy claim is made. Production modules are imported, never copied.
"""

import importlib
import os
from pathlib import Path

import numpy as np
import pytest

from meeting_audio import RingBuffer, RingBufferVADCoordinator, diarize_speech_segment_words
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.ports.speaker_diarizer import SpeakerDiarizerPort


@pytest.fixture
def existing_source(monkeypatch):
    root = os.environ.get("MIA_VAD_ASR_SOURCE_ROOT")
    if not root:
        pytest.skip("set MIA_VAD_ASR_SOURCE_ROOT for cross-checkout integration")
    assert (Path(root) / "VAD/pipeline/ingest.py").is_file()
    monkeypatch.syspath_prepend(root)
    return importlib.import_module("VAD.pipeline.ingest")


def waveform(sr):
    rng = np.random.default_rng(42)
    t = np.arange(3 * sr) / sr
    x = (rng.standard_normal(t.size) * 0.002).astype(np.float32)
    active = (t >= 0.7) & (t < 1.8)
    voiced = sum(np.sin(2 * np.pi * 120 * k * t) / k for k in range(1, 15))
    x[active] += (0.1 * voiced[active]).astype(np.float32)
    return x


class KnownTurns(SpeakerDiarizerPort):
    async def diarize(self, audio_slice):
        return SpeakerResult(speaker_id="speaker-01", confidence=0.9)

    async def diarize_turns(self, audio_slice):
        return [SpeakerTurn(
            start_ms=audio_slice.start_ms, end_ms=audio_slice.end_ms,
            speaker_id="speaker-01", confidence=0.9,
        )]


@pytest.mark.asyncio
@pytest.mark.parametrize("sr", [8000, 16000])
@pytest.mark.parametrize("chunk", [137, 1600, 10000])
async def test_real_vad_crop_asr_projection_and_speaker_bridge(existing_source, sr, chunk):
    audio = waveform(sr)
    adapter = existing_source.VADIngestAdapter(sample_rate=sr)
    ring = RingBuffer(capacity=len(audio), sample_rate=sr)
    bridge = RingBufferVADCoordinator(ring, adapter)
    spans = []
    for pos in range(0, len(audio), chunk):
        ring.write(audio[pos:pos + chunk])
        spans.extend(bridge.pump_available())
    spans.extend(bridge.flush())
    assert spans
    assert bridge.flush() == []

    reference = existing_source.VADIngestAdapter(sample_rate=sr)
    expected = reference.feed(audio, 0) + reference.flush()
    assert spans == expected

    contracts = importlib.import_module("VAD.pipeline.contracts")
    crops = importlib.import_module("VAD.pipeline.asr_contracts")
    service_module = importlib.import_module("ASR.service")
    fake_module = importlib.import_module("ASR.fake_backend")
    backend = fake_module.FakeASRBackend()
    service = service_module.ASRTranscriptionService(backend)
    for segment_id, span in enumerate(spans):
        segment = crops.make_speech_segment_audio(
            audio, sr,
            contracts.VADSegment(span.start_sample / sr, span.end_sample / sr),
            segment_id,
        )
        pre = round(0.08 * sr)
        assert segment.crop_start_sample == max(0, span.start_sample - pre)
        assert segment.crop_end_sample == min(len(audio), span.end_sample + pre)
        np.testing.assert_array_equal(
            segment.waveform, audio[segment.crop_start_sample:segment.crop_end_sample]
        )
        raw, projected = service.process_segment(segment)
        assert raw.words and projected.words
        for relative, absolute in zip(raw.words, projected.words, strict=True):
            assert absolute.start_s == pytest.approx(segment.crop_start_time_s + relative.start_s)
        turns, attributed = await diarize_speech_segment_words(
            segment, KnownTurns(), projected.words
        )
        assert turns and attributed
        assert all(word.speaker_id == "speaker-01" for word in attributed)
    adapter.reset()
    assert adapter.next_sample_index == 0


@pytest.mark.parametrize("sr", [8000, 16000])
def test_real_resync_preserves_pending_speech(existing_source, sr):
    audio = waveform(sr)
    adapter = existing_source.VADIngestAdapter(sample_rate=sr)
    reference = existing_source.VADIngestAdapter(sample_rate=sr)
    ring = RingBuffer(capacity=sr, sample_rate=sr)
    bridge = RingBufferVADCoordinator(ring, adapter)
    # Stop inside a voiced burst, leaving an active segment to finalize on resync.
    cut = int(1.5 * sr)
    for pos in range(0, cut, sr // 10):
        piece = audio[pos:min(pos + sr // 10, cut)]
        ring.write(piece)
        assert bridge.pump_available() == reference.feed(piece, pos)
    extra = np.zeros(2 * sr, dtype=np.float32)
    ring.write(extra)
    resume = ring.read_pointer
    old = reference.resync(resume)
    assert old, "fixture must leave speech pending before overflow"
    expected = old + reference.feed(extra[-sr:], resume)
    assert bridge.pump_available() == expected
    assert bridge.flush() == reference.flush()
