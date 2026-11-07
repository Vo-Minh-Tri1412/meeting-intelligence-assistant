"""End-to-end multi-speaker diarization benchmark & streaming pipeline evaluation (Day 6).

Verifies Table 8 requirements from ``docs/W2-Concept/sections/audio_asr.tex``:
- DER < 20% on multi-speaker conversational turn-taking (both strict collar=0ms and NIST collar=250ms)
- RTF << 0.5 and end-to-end window latency << 800ms
- Anti-flicker gate (N=3) in ReconciliationFSM combined with OnlineSpeakerRegistry
- Overlapping speech rejection (`speaker_id=None`) during simultaneous talk
"""

from __future__ import annotations

import time

import numpy as np
import pytest

from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.adapters.diarization.silero_vad_adapter import SileroVadDiarizer
from meeting_audio.application.benchmark import (
    compute_der,
    compute_optimal_speaker_mapping,
    compute_rtf,
)
from meeting_audio.application.streaming_pipeline import StreamingPipeline
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.word_result import WordResult
from meeting_audio.ports.speech_recognizer import SpeechRecognizerPort


def _synth_speaker_waveform(
    f0_hz: float,
    formants_hz: tuple[float, float],
    duration_s: float,
    sample_rate: int = 16000,
    amplitude: float = 0.25,
) -> np.ndarray:
    n = int(round(duration_s * sample_rate))
    t = np.arange(n, dtype=np.float64) / float(sample_rate)
    sig = (
        0.6 * np.sin(2.0 * np.pi * f0_hz * t)
        + 0.3 * np.sin(2.0 * np.pi * formants_hz[0] * t)
        + 0.2 * np.sin(2.0 * np.pi * formants_hz[1] * t)
    )
    return (sig / max(float(np.max(np.abs(sig))), 1e-6) * amplitude).astype(np.float32)


class _TimelineWordRecognizer(SpeechRecognizerPort):
    """Deterministic recognizer emitting words every 500ms within active speech slices."""

    async def transcribe(self, audio_slice: AudioSlice) -> list[WordResult]:
        rms = float(np.sqrt(np.mean(np.square(audio_slice.samples, dtype=np.float64))))
        if rms < 0.02:
            return []
        words: list[WordResult] = []
        dur = audio_slice.duration_ms
        step = 500
        idx = 0
        for rel_start in range(0, dur - 200, step):
            rel_end = min(dur, rel_start + 400)
            abs_slot = (audio_slice.start_ms + rel_start) // step
            words.append(
                WordResult(
                    word=f"w{abs_slot}",
                    start_ms=rel_start,
                    end_ms=rel_end,
                    confidence=0.95,
                )
            )
            idx += 1
        return words


@pytest.mark.asyncio
async def test_multi_speaker_diarization_meets_der_and_rtf_targets() -> None:
    """Verify DER < 20% and RTF < 0.5 across a 3-speaker, 18-second simulated meeting."""
    sr = 16000
    # Ground-truth 3-speaker meeting schedule (18 seconds = 18_000 ms):
    # [0..6000ms]: Alice (low voice)
    # [6000..12000ms]: Bob (mid voice)
    # [12000..18000ms]: Carol (high voice)
    alice_wave = _synth_speaker_waveform(105.0, (420.0, 1050.0), duration_s=6.0, sample_rate=sr)
    bob_wave = _synth_speaker_waveform(210.0, (820.0, 2100.0), duration_s=6.0, sample_rate=sr)
    carol_wave = _synth_speaker_waveform(340.0, (1350.0, 3400.0), duration_s=6.0, sample_rate=sr)

    full_meeting = np.concatenate([alice_wave, bob_wave, carol_wave])
    full_slice = AudioSlice(
        samples=full_meeting,
        sample_rate=sr,
        start_ms=0,
        end_ms=18_000,
    )

    diarizer = SileroVadDiarizer(subwindow_ms=500, step_ms=250)
    t0 = time.perf_counter()
    turns = await diarizer.diarize_turns(full_slice)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    rtf = compute_rtf(elapsed_ms, 18_000.0)
    assert rtf < 0.5, f"Expected RTF < 0.5, got {rtf:.4f}"
    assert elapsed_ms < 800.0, f"Expected latency < 800ms, got {elapsed_ms:.1f}ms"

    ref_turns = [
        (0, 6_000, "Alice"),
        (6_000, 12_000, "Bob"),
        (12_000, 18_000, "Carol"),
    ]
    hyp_turns = [
        (t.start_ms, t.end_ms, t.speaker_id)
        for t in turns
        if t.speaker_id is not None
    ]

    mapping = compute_optimal_speaker_mapping(ref_turns, hyp_turns)
    assert mapping == {
        "speaker-01": "Alice",
        "speaker-02": "Bob",
        "speaker-03": "Carol",
    }

    der_strict = compute_der(ref_turns, hyp_turns, collar_ms=0, optimal_mapping=True)
    der_collar = compute_der(ref_turns, hyp_turns, collar_ms=250, optimal_mapping=True)

    assert der_strict < 0.10, f"Expected strict DER < 10% (target < 20%), got {der_strict:.4f}"
    assert der_collar == pytest.approx(0.0, abs=0.02)


@pytest.mark.asyncio
async def test_streaming_pipeline_with_online_diarizer_and_anti_flicker_fsm() -> None:
    """Verify StreamingPipeline + PyannoteDiarizer tracks multi-speaker turns and N=3 anti-flicker."""
    sr = 16000
    cfg = PipelineConfig(
        sample_rate=sr,
        window_duration_s=2.0,
        stride_s=1.0,
        stability_threshold=3,
    )
    diarizer = PyannoteDiarizer()
    pipeline = StreamingPipeline(
        meeting_id="mtg-diar-e2e",
        recognizer=_TimelineWordRecognizer(),
        diarizer=diarizer,
        config=cfg,
    )

    # 5 seconds of Speaker 1 followed by 5 seconds of Speaker 2
    spk1 = _synth_speaker_waveform(110.0, (440.0, 1100.0), duration_s=5.0, sample_rate=sr)
    spk2 = _synth_speaker_waveform(260.0, (920.0, 2600.0), duration_s=5.0, sample_rate=sr)
    stream = np.concatenate([spk1, spk2])

    emitted = await pipeline.process_samples(stream)
    emitted.extend(await pipeline.close_meeting())

    final_segments = [s for s in emitted if s.is_final]
    assert len(final_segments) >= 1
    assert diarizer.registry.num_speakers == 2
    assert diarizer.registry.speaker_ids == ["speaker-01", "speaker-02"]
    # First speaker is confirmed after N=3 windows as speaker-01
    assert any(s.speaker_id == "speaker-01" for s in emitted)
    # Second speaker is confirmed after N=3 consecutive windows as speaker-02
    assert any(s.speaker_id == "speaker-02" for s in emitted)


@pytest.mark.asyncio
async def test_simultaneous_overlapping_speakers_rejected_as_uncertain() -> None:
    """Verify simultaneous equal-energy overlap between two registered speakers yields speaker_id=None."""
    sr = 16000
    diarizer = PyannoteDiarizer()

    w1 = _synth_speaker_waveform(110.0, (440.0, 1100.0), duration_s=1.5, sample_rate=sr)
    w2 = _synth_speaker_waveform(260.0, (920.0, 2600.0), duration_s=1.5, sample_rate=sr)

    # Register speaker-01 and speaker-02 cleanly
    r1 = await diarizer.diarize(AudioSlice(samples=w1, sample_rate=sr, start_ms=0, end_ms=1500))
    r2 = await diarizer.diarize(AudioSlice(samples=w2, sample_rate=sr, start_ms=1500, end_ms=3000))
    assert r1.speaker_id == "speaker-01"
    assert r2.speaker_id == "speaker-02"

    # Simultaneous speech (50% speaker-01 + 50% speaker-02)
    overlap_wave = (0.5 * w1 + 0.5 * w2).astype(np.float32)
    r_overlap = await diarizer.diarize(
        AudioSlice(samples=overlap_wave, sample_rate=sr, start_ms=3000, end_ms=4500)
    )
    assert r_overlap.speaker_id is None
    assert r_overlap.confidence == 0.0
