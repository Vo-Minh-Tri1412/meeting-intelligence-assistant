import numpy as np
import pytest

from meeting_api.multitrack_shadow import RATE, AdaptiveCropSegmenter, MergedCropSegmenter
from meeting_audio.vad.pipeline.ingest import SpeechSpan


class OpenSpeech:
    """Model a VAD span which remains open until the actual EOF."""

    next_sample_index = 0

    def feed(self, block, index):
        assert index == self.next_sample_index
        self.next_sample_index += len(block)
        return []

    def speech_frontier(self):
        return 0, 0

    def flush(self):
        return [SpeechSpan(0, self.next_sample_index)]


def collect(signal, size, max_seconds):
    segmenter = AdaptiveCropSegmenter(max_seconds)
    segmenter.vad = OpenSpeech()
    output = []
    for start in range(0, len(signal), size):
        output.extend(segmenter.consume(signal[start:start + size]))
        assert segmenter.buffered_samples < (max_seconds + 1) * RATE
    assert len(output) >= 3  # Publication before EOF.
    output.extend(segmenter.consume(signal[:0], eof=True))
    assert segmenter.buffered_samples == 0
    assert segmenter.finalized == len(signal)
    return output


@pytest.mark.parametrize("max_seconds", [8, 10])
def test_force_split_retains_every_sample_before_eof_and_ignores_chunk_sizes(max_seconds):
    speech = np.full(37 * RATE, 0.5, dtype=np.float32)
    quiet = max_seconds * RATE - 5 * RATE // 50
    speech[quiet - RATE // 50:quiet] = 0.025
    baseline = collect(speech, RATE // 10, max_seconds)
    perturbed = collect(speech, 529, max_seconds)
    assert baseline[0][0].crop_end_sample == quiet
    cursor = 0
    for (crop, reason), (other, other_reason) in zip(baseline, perturbed, strict=True):
        assert (crop.crop_start_sample, crop.crop_end_sample, reason) == (
            other.crop_start_sample, other.crop_end_sample, other_reason,
        )
        assert 0 < crop.crop_end_sample - cursor <= max_seconds * RATE
        assert crop.crop_start_sample == cursor
        np.testing.assert_array_equal(crop.waveform, speech[cursor:crop.crop_end_sample])
        cursor = crop.crop_end_sample
    assert baseline[-1][1] == "EOF"
    assert cursor == len(speech)


def test_short_natural_utterance_emits_before_eof_with_context():
    class ShortSpeech(OpenSpeech):
        def feed(self, block, index):
            super().feed(block, index)
            return [SpeechSpan(RATE, 2 * RATE)] if index == 2 * RATE else []

        def speech_frontier(self):
            active = RATE if RATE <= self.next_sample_index <= 2 * RATE else None
            return active, active if active is not None else self.next_sample_index

        def flush(self):
            return []

    segmenter = AdaptiveCropSegmenter(10)
    segmenter.vad = ShortSpeech()
    audio = np.zeros(3 * RATE, dtype=np.float32)
    crops = list(segmenter.consume(audio))
    [(crop, boundary)] = crops
    assert boundary == "NATURAL"
    assert crop.segment.duration_s < 2
    assert crop.crop_start_sample < round(crop.segment.start_time_s * RATE)
    assert crop.crop_end_sample > round(crop.segment.end_time_s * RATE)
    assert not list(segmenter.consume(audio[:0], eof=True))


@pytest.mark.parametrize("gap_ms, window_count", [(300, 1), (301, 2)])
def test_merged_crops_bridge_only_the_configured_pause(gap_ms, window_count):
    spans = [
        SpeechSpan(RATE, 2 * RATE),
        SpeechSpan(2 * RATE + gap_ms * RATE // 1000, 3 * RATE),
    ]

    class TimedSpeech(OpenSpeech):
        def feed(self, block, index):
            super().feed(block, index)
            return [span for span in spans if index < span.end_sample <= self.next_sample_index]

        def speech_frontier(self):
            active = next((span.start_sample for span in spans
                           if span.start_sample <= self.next_sample_index < span.end_sample), None)
            return active, self.next_sample_index if active is None else active

        def flush(self):
            return []

    segmenter = MergedCropSegmenter(10, 300)
    segmenter.vad = TimedSpeech()
    crops = list(segmenter.consume(np.zeros(4 * RATE, dtype=np.float32)))
    assert len(crops) == window_count
    assert all(reason == "NATURAL" for _, reason in crops)
    assert not list(segmenter.consume(np.empty(0, dtype=np.float32), eof=True))


def test_merged_crops_strict_cap_and_continuity_before_eof():
    segmenter = MergedCropSegmenter(10, 300)
    segmenter.vad = OpenSpeech()
    signal = np.full(22 * RATE, 0.5, dtype=np.float32)
    crops = list(segmenter.consume(signal))
    assert [reason for _, reason in crops] == ["FORCED", "FORCED"]
    crops.extend(segmenter.consume(signal[:0], eof=True))
    cursor = 0
    for crop, _ in crops:
        assert crop.crop_start_sample == cursor
        assert 0 < len(crop.waveform) <= 10 * RATE
        cursor = crop.crop_end_sample
    assert cursor == len(signal)


def test_analyze_cuts_open_speech_and_keeps_vad_and_source_continuity():
    segmenter = MergedCropSegmenter(10, 300)
    vad = segmenter.vad = OpenSpeech()
    signal = np.full(16 * RATE, 0.5, dtype=np.float32)
    small = 2 * RATE // 50
    assert not list(segmenter.consume(signal[:small], analyze_cut=True))
    assert not list(segmenter.consume(signal[small:2 * RATE]))
    [(first, first_reason)] = segmenter.consume(signal[2 * RATE:3 * RATE], analyze_cut=True)
    assert first_reason == "ANALYZE"
    assert first.crop_end_sample == 3 * RATE
    assert segmenter.vad is vad
    assert not list(segmenter.consume(signal[:0], analyze_cut=True))

    crops = [(first, first_reason), *segmenter.consume(signal[3 * RATE:], analyze_cut=True)]
    crops.extend(segmenter.consume(signal[:0], eof=True))
    cursor = 0
    for crop, _ in crops:
        assert crop.crop_start_sample == cursor
        assert 0 < len(crop.waveform) <= 10 * RATE
        np.testing.assert_array_equal(crop.waveform, signal[cursor:crop.crop_end_sample])
        cursor = crop.crop_end_sample
    assert cursor == len(signal)
