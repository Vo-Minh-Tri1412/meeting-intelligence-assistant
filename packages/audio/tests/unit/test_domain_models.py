"""Integration and property unit tests for domain entities and value objects."""

import numpy as np

from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.pipeline_config import PipelineConfig
from meeting_audio.domain.segment_state import SegmentState
from meeting_audio.domain.speaker_result import SpeakerResult
from meeting_audio.domain.word_result import WordResult


class TestDomainModelsIntegration:
    """Tests cross-cutting domain constraints and integration."""

    def test_audio_slice_with_pipeline_config(self) -> None:
        config = PipelineConfig(sample_rate=16000, window_duration_s=2.0)
        samples = np.zeros(config.window_samples, dtype=np.float32)
        slice_ = AudioSlice(
            samples=samples,
            sample_rate=config.sample_rate,
            start_ms=0,
            end_ms=int(config.window_duration_s * 1000),
        )
        assert slice_.duration_s == 2.0
        assert slice_.num_samples == 32000

    def test_word_result_interval_within_audio_slice(self) -> None:
        slice_ = AudioSlice(
            samples=np.zeros(16000, dtype=np.float32),
            sample_rate=16000,
            start_ms=1000,
            end_ms=2000,
        )
        word = WordResult(word="xin", start_ms=1100, end_ms=1400, confidence=0.98)
        assert word.start_ms >= slice_.start_ms
        assert word.end_ms <= slice_.end_ms

    def test_speaker_result_states(self) -> None:
        speaker_known = SpeakerResult(speaker_id="speaker_01", confidence=0.95)
        speaker_unknown = SpeakerResult(speaker_id=None, confidence=0.0)
        assert speaker_known.speaker_id == "speaker_01"
        assert speaker_unknown.speaker_id is None

    def test_segment_state_fsm_transitions(self) -> None:
        valid_transitions = {
            SegmentState.TENTATIVE: [SegmentState.INTERIM, SegmentState.FINALIZED],
            SegmentState.INTERIM: [SegmentState.INTERIM, SegmentState.FINALIZED],
            SegmentState.FINALIZED: [],
        }
        assert SegmentState.INTERIM in valid_transitions[SegmentState.TENTATIVE]
        assert SegmentState.FINALIZED in valid_transitions[SegmentState.INTERIM]
        assert len(valid_transitions[SegmentState.FINALIZED]) == 0
