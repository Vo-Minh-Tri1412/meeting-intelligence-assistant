"""Unit tests for Day 5 WordSpeakerAligner and SpeechSegmentAudio diarization handoff."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pytest

from meeting_audio.adapters.diarization.pyannote_adapter import PyannoteDiarizer
from meeting_audio.application.vad_handoff_bridge import (
    diarize_speech_segment,
    diarize_speech_segment_words,
    projected_words_to_word_results,
)
from meeting_audio.application.word_speaker_aligner import (
    assign_speakers_to_words,
    group_words_by_speaker,
)
from meeting_audio.domain.speaker_turn import SpeakerTurn
from meeting_audio.domain.speech_segment import SpeechSegmentAudio
from meeting_audio.domain.word_result import WordResult


@dataclass(frozen=True)
class _FakeProjectedWord:
    """Matches Quân's ASR.reconciliation.ProjectedWord."""

    text: str
    start_s: float | None = None
    end_s: float | None = None
    confidence: float | None = None


def _synth_voice(f0_hz: float, formants_hz: tuple[float, float], duration_s: float, sr: int = 16000) -> np.ndarray:
    t = np.arange(int(duration_s * sr), dtype=np.float64) / float(sr)
    sig = (
        0.6 * np.sin(2.0 * np.pi * f0_hz * t)
        + 0.3 * np.sin(2.0 * np.pi * formants_hz[0] * t)
        + 0.2 * np.sin(2.0 * np.pi * formants_hz[1] * t)
    )
    return (sig / max(float(np.max(np.abs(sig))), 1e-6) * 0.25).astype(np.float32)


def test_assign_speakers_to_words_by_maximum_temporal_overlap() -> None:
    turns = [
        SpeakerTurn(start_ms=0, end_ms=1000, speaker_id="speaker-01", confidence=0.90),
        SpeakerTurn(start_ms=1000, end_ms=2200, speaker_id="speaker-02", confidence=0.85),
    ]
    words = [
        WordResult(word="xin", start_ms=100, end_ms=450, confidence=0.95),
        WordResult(word="chào", start_ms=450, end_ms=950, confidence=0.92),
        # Straddles boundary 1000ms, but 75% (300ms vs 100ms) is inside speaker-02
        WordResult(word="mình", start_ms=900, end_ms=1300, confidence=0.88),
        WordResult(word="tên", start_ms=1300, end_ms=1700, confidence=0.91),
        WordResult(word="Quân", start_ms=1700, end_ms=2100, confidence=0.94),
    ]

    attributed = assign_speakers_to_words(words, turns)
    assert [w.speaker_id for w in attributed] == [
        "speaker-01",
        "speaker-01",
        "speaker-02",
        "speaker-02",
        "speaker-02",
    ]

    groups = group_words_by_speaker(attributed)
    assert len(groups) == 2
    assert groups[0][0] == "speaker-01"
    assert [w.word for w in groups[0][1]] == ["xin", "chào"]
    assert groups[1][0] == "speaker-02"
    assert [w.word for w in groups[1][1]] == ["mình", "tên", "Quân"]


def test_assign_speakers_to_words_preserves_uncertainty_on_overlap_or_ambiguity() -> None:
    turns = [
        SpeakerTurn(start_ms=0, end_ms=500, speaker_id="speaker-01", confidence=0.90),
        SpeakerTurn(start_ms=500, end_ms=1000, speaker_id="speaker-02", confidence=0.90),
        SpeakerTurn(start_ms=1000, end_ms=1500, speaker_id=None, confidence=0.0, is_overlap=True),
    ]
    words = [
        # 50/50 split between speaker-01 (200ms) and speaker-02 (200ms) -> ambiguous -> None
        WordResult(word="ờ", start_ms=300, end_ms=700, confidence=0.80),
        # Inside overlapping speech interval -> None
        WordResult(word="đúng", start_ms=1050, end_ms=1450, confidence=0.75),
        # Outside all speaker turns -> None
        WordResult(word="rồi", start_ms=2000, end_ms=2300, confidence=0.85),
    ]

    attributed = assign_speakers_to_words(words, turns)
    assert [w.speaker_id for w in attributed] == [None, None, None]
    assert all(w.speaker_confidence == 0.0 for w in attributed)


@pytest.mark.asyncio
async def test_diarize_speech_segment_and_projected_words_handoff() -> None:
    sr = 16000
    diarizer = PyannoteDiarizer(subwindow_ms=500, step_ms=250)

    # Segment 1: Speaker 1 (1.0s active speech + 80ms pre/post roll silence)
    pre_post = np.zeros(int(0.08 * sr), dtype=np.float32)
    spk1_wave = np.concatenate([pre_post, _synth_voice(110.0, (450.0, 1100.0), 1.0, sr), pre_post])
    seg1 = SpeechSegmentAudio(
        waveform=spk1_wave,
        sample_rate=sr,
        speech_start_time_s=0.08,
        speech_end_time_s=1.08,
        crop_start_time_s=0.0,
        crop_end_time_s=1.16,
    )

    # Segment 2: Speaker 2 (1.0s active speech + 80ms pre/post roll silence)
    spk2_wave = np.concatenate([pre_post, _synth_voice(240.0, (850.0, 2400.0), 1.0, sr), pre_post])
    seg2 = SpeechSegmentAudio(
        waveform=spk2_wave,
        sample_rate=sr,
        speech_start_time_s=2.08,
        speech_end_time_s=3.08,
        crop_start_time_s=2.0,
        crop_end_time_s=3.16,
    )

    res1 = await diarize_speech_segment(seg1, diarizer)
    res2 = await diarize_speech_segment(seg2, diarizer)
    assert res1.speaker_id == "speaker-01"
    assert res2.speaker_id == "speaker-02"

    # Segment 3: Mid-segment turn switch (Speaker 1 for 1.0s then Speaker 2 for 1.0s)
    mixed_wave = np.concatenate(
        [
            _synth_voice(110.0, (450.0, 1100.0), 1.0, sr),
            _synth_voice(240.0, (850.0, 2400.0), 1.0, sr),
        ]
    )
    seg3 = SpeechSegmentAudio(
        waveform=mixed_wave,
        sample_rate=sr,
        speech_start_time_s=4.0,
        speech_end_time_s=6.0,
        crop_start_time_s=4.0,
        crop_end_time_s=6.0,
    )
    projected_words = [
        _FakeProjectedWord(text="báo", start_s=4.10, end_s=4.45, confidence=0.93),
        _FakeProjectedWord(text="cáo", start_s=4.45, end_s=4.85, confidence=0.91),
        _FakeProjectedWord(text="tiếp", start_s=5.15, end_s=5.50, confidence=0.90),
        _FakeProjectedWord(text="theo", start_s=5.50, end_s=5.90, confidence=0.94),
    ]

    converted = projected_words_to_word_results(projected_words)
    assert len(converted) == 4
    assert converted[0].start_ms == 4100

    turns, attributed = await diarize_speech_segment_words(seg3, diarizer, projected_words)
    assert len(turns) >= 2
    assert [w.speaker_id for w in attributed] == [
        "speaker-01",
        "speaker-01",
        "speaker-02",
        "speaker-02",
    ]
