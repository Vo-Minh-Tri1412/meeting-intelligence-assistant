"""Integration tests connecting VADIngestAdapter with the ASR Audio Handoff contract."""

from __future__ import annotations

import weakref

import numpy as np
import pytest

from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio, make_speech_segment_audio
from meeting_audio.vad.pipeline.contracts import VADSegment
from meeting_audio.vad.pipeline.ingest import SampleDiscontinuityError, VADIngestAdapter
from meeting_audio.vad.pipeline.streaming_handoff import StreamingAudioHandoffBuffer
from meeting_audio.vad.state_machine import StateMachineConfig

SR_16K = 16000
SR_8K = 8000


def synth_audio(seconds: float = 4.0, bursts=((1.0, 1.8), (2.5, 3.2)), sr: int = SR_16K, seed: int = 42) -> np.ndarray:
    """Generate reproducible synthetic audio with clear harmonic bursts on low noise."""
    rng = np.random.default_rng(seed)
    n = int(round(seconds * sr))
    x = (rng.standard_normal(n) * 0.002).astype(np.float32)
    t = np.arange(n) / sr
    for a, b in bursts:
        m = (t >= a) & (t < b)
        ph = 2 * np.pi * np.cumsum(np.full(int(m.sum()), 150.0)) / sr
        sig = sum(np.sin(k * ph) / k for k in range(1, 15))
        env = np.minimum(1.0, np.minimum(t[m] - a, b - t[m]) / 0.03)
        x[m] += (0.15 * env * sig).astype(np.float32)
    return x


def test_real_vad_offline_handoff() -> None:
    sr = SR_16K
    wave = synth_audio(seconds=4.0, bursts=((1.0, 1.8),), sr=sr)
    adapter = VADIngestAdapter(sample_rate=sr)

    spans = adapter.feed(wave, first_sample_index=0) + adapter.flush()
    assert len(spans) == 1
    span = spans[0]

    segment = VADSegment(span.start_sample / sr, span.end_sample / sr)
    audio_segment = make_speech_segment_audio(
        wave, sr, segment, segment_id=0, pre_roll_ms=80.0, post_roll_ms=80.0
    )

    assert isinstance(audio_segment, SpeechSegmentAudio)
    assert audio_segment.segment_id == 0
    assert audio_segment.sample_rate == sr

    pre_samples = int(round(0.080 * sr))
    post_samples = int(round(0.080 * sr))
    expected_start = max(0, span.start_sample - pre_samples)
    expected_end = min(len(wave), span.end_sample + post_samples)

    assert audio_segment.crop_start_sample == expected_start
    assert audio_segment.crop_end_sample == expected_end
    assert np.array_equal(audio_segment.waveform, wave[expected_start:expected_end])

    # Timestamp projection: relative 0 inside crop corresponds to crop_start_time_s
    assert audio_segment.absolute_time(0.0) == pytest.approx(expected_start / sr)
    rel_speech_start = (span.start_sample - expected_start) / sr
    assert audio_segment.absolute_time(rel_speech_start) == pytest.approx(span.start_sample / sr)


@pytest.mark.parametrize("sr", [SR_8K, SR_16K])
def test_bounded_handoff_limits_padded_audio_and_releases_emitted_segments(sr):
    audio = synth_audio(seconds=3.0, bursts=((0.5, 2.9),), sr=sr)[:-3]
    handoff = StreamingAudioHandoffBuffer(
        sample_rate=sr,
        state_machine_config=StateMachineConfig(max_speech_ms=840, split_search_ms=150),
    )
    references = []

    def check(segments):
        for segment in segments:
            assert len(segment.waveform) <= sr
            assert segment.crop_end_sample <= len(audio)
            np.testing.assert_array_equal(
                segment.waveform, audio[segment.crop_start_sample : segment.crop_end_sample],
            )
            references.append(weakref.ref(segment))

    packet = sr // 10
    for start in range(0, len(audio), packet):
        check(handoff.feed(audio[start : start + packet], first_sample_index=start))
    tail = handoff.flush()
    assert tail[-1].is_last
    check(tail)
    del tail
    assert len(references) >= 3
    assert all(reference() is None for reference in references)


def test_real_vad_streaming_handoff() -> None:
    sr = SR_16K
    wave = synth_audio(seconds=4.0, bursts=((1.0, 1.8),), sr=sr)
    adapter = VADIngestAdapter(sample_rate=sr)

    chunk_size = 1000
    pos = 0
    pending_spans = []
    emitted_segments = []
    pre_samples = int(round(0.080 * sr))
    post_samples = int(round(0.080 * sr))

    while pos < len(wave):
        chunk = wave[pos : pos + chunk_size]
        new_spans = adapter.feed(chunk, first_sample_index=pos)
        pos += len(chunk)

        for s in new_spans:
            pending_spans.append(s)

        # Check if any pending spans have required post-roll in received audio
        ready = []
        for s in pending_spans:
            if s.end_sample + post_samples <= pos:
                seg = VADSegment(s.start_sample / sr, s.end_sample / sr)
                audio_seg = make_speech_segment_audio(
                    wave[:pos], sr, seg, segment_id=len(emitted_segments), pre_roll_ms=80.0, post_roll_ms=80.0
                )
                emitted_segments.append(audio_seg)
                ready.append(s)
        for r in ready:
            pending_spans.remove(r)

    # Flush tail
    tail_spans = adapter.flush()
    for s in tail_spans + pending_spans:
        seg = VADSegment(s.start_sample / sr, s.end_sample / sr)
        audio_seg = make_speech_segment_audio(
            wave, sr, seg, segment_id=len(emitted_segments), pre_roll_ms=80.0, post_roll_ms=80.0
        )
        emitted_segments.append(audio_seg)

    assert len(emitted_segments) == 1
    assert emitted_segments[0].segment_id == 0
    assert emitted_segments[0].crop_start_sample == max(0, emitted_segments[0].segment.start_time_s * sr - pre_samples)


def test_real_vad_chunk_partition_invariance() -> None:
    sr = SR_16K
    wave = synth_audio(seconds=5.0, bursts=((1.0, 1.8), (3.0, 3.6)), sr=sr)

    chunk_sizes = [80, 160, 333, 1000, 3200]
    results_by_chunk = {}

    for chunk_size in chunk_sizes:
        adapter = VADIngestAdapter(sample_rate=sr)
        spans = []
        pos = 0
        while pos < len(wave):
            c = wave[pos : pos + chunk_size]
            spans.extend(adapter.feed(c, first_sample_index=pos))
            pos += len(c)
        spans.extend(adapter.flush())

        segments = [
            make_speech_segment_audio(
                wave, sr, VADSegment(s.start_sample / sr, s.end_sample / sr), segment_id=i, pre_roll_ms=80.0, post_roll_ms=80.0
            )
            for i, s in enumerate(spans)
        ]
        results_by_chunk[chunk_size] = segments

    baseline = results_by_chunk[chunk_sizes[0]]
    assert len(baseline) == 2

    for size in chunk_sizes[1:]:
        current = results_by_chunk[size]
        assert len(current) == len(baseline)
        for b, c in zip(baseline, current, strict=True):
            assert b.crop_start_sample == c.crop_start_sample
            assert b.crop_end_sample == c.crop_end_sample
            assert np.array_equal(b.waveform, c.waveform)


def test_real_vad_eof_post_roll_clipping() -> None:
    sr = SR_16K
    # End audio at 2.0s, burst ends at 1.8s -> only 0.2s of margin, test with large post-roll (300ms)
    wave = synth_audio(seconds=2.0, bursts=((1.0, 1.8),), sr=sr)
    adapter = VADIngestAdapter(sample_rate=sr)

    spans = adapter.feed(wave, first_sample_index=0) + adapter.flush()
    assert len(spans) == 1
    span = spans[0]

    seg = VADSegment(span.start_sample / sr, span.end_sample / sr)
    # Request post-roll of 300 ms (4800 samples)
    # 1.8s + 0.3s = 2.1s (exceeds wave length of 2.0s)
    audio_seg = make_speech_segment_audio(
        wave, sr, seg, segment_id=0, pre_roll_ms=80.0, post_roll_ms=300.0
    )

    assert audio_seg.crop_end_sample == len(wave)
    assert audio_seg.crop_end_time_s == pytest.approx(len(wave) / sr)


def test_real_vad_discontinuity() -> None:
    sr = SR_16K
    wave = synth_audio(seconds=2.0, bursts=((1.0, 1.5),), sr=sr)
    adapter = VADIngestAdapter(sample_rate=sr)

    adapter.feed(wave[:16000], first_sample_index=0)
    assert adapter.next_sample_index == 16000

    # Gap: feed starting at 18000 instead of 16000
    with pytest.raises(SampleDiscontinuityError) as exc_gap:
        adapter.feed(wave[18000:], first_sample_index=18000)
    assert exc_gap.value.kind == "gap"

    # Overlap: feed starting at 14000 instead of 16000
    with pytest.raises(SampleDiscontinuityError) as exc_overlap:
        adapter.feed(wave[14000:], first_sample_index=14000)
    assert exc_overlap.value.kind == "overlap"


def test_real_vad_8k_and_16k_sample_rates() -> None:
    for sr in (SR_8K, SR_16K):
        wave = synth_audio(seconds=4.0, bursts=((1.0, 1.8),), sr=sr)
        adapter = VADIngestAdapter(sample_rate=sr)

        spans = adapter.feed(wave, first_sample_index=0) + adapter.flush()
        assert len(spans) == 1
        span = spans[0]

        # In 16k: hop is 80 samples (5ms); in 8k: hop is 40 samples (5ms)
        expected_hop = 40 if sr == 8000 else 80
        assert span.start_sample % expected_hop == 0
        assert span.end_sample % expected_hop == 0

        seg = VADSegment(span.start_sample / sr, span.end_sample / sr)
        audio_seg = make_speech_segment_audio(
            wave, sr, seg, segment_id=0, pre_roll_ms=80.0, post_roll_ms=80.0
        )
        assert audio_seg.sample_rate == sr
        assert audio_seg.waveform.size == audio_seg.crop_end_sample - audio_seg.crop_start_sample
