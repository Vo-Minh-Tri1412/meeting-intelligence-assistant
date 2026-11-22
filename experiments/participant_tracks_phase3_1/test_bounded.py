import numpy as np
import pytest

from experiments.participant_tracks_phase3_1.bounded import partitions, split
from meeting_audio.vad.pipeline.asr_contracts import SpeechSegmentAudio
from meeting_audio.vad.pipeline.contracts import VADSegment


@pytest.mark.parametrize('rate', [8000, 16000])
@pytest.mark.parametrize('seconds', [0.1, 19.99, 20, 20.05, 42, 61, 120])
def test_disjoint_boundaries_and_tail(rate, seconds):
    count = round(seconds * rate)
    ranges = partitions(count, rate)
    assert ranges[0][0] == 0 and ranges[-1][1] == count
    assert all(b - a <= 20 * rate for a, b in ranges)
    assert all(a[1] == b[0] for a, b in zip(ranges, ranges[1:]))
    assert sum(b - a for a, b in ranges) == count


def test_split_preserves_every_source_sample_and_original():
    rate = 16000
    wave = np.linspace(-0.4, 0.4, 42 * rate, dtype='float32')
    audio = SpeechSegmentAudio(7, VADSegment(1, 43), 16000, 43 * 16000, 1, 43, rate, wave)
    children = [c for _, c in split(audio)]
    assert len(children) == 3
    assert np.array_equal(np.concatenate([c.waveform for c in children]), wave)
    assert children[0].crop_start_sample == 16000 and children[-1].crop_end_sample == 43 * 16000
    assert audio.segment_id == 7


def test_short_crop_identity_unchanged():
    a = SpeechSegmentAudio(2, VADSegment(0, 1), 0, 16000, 0, 1, 16000, np.zeros(16000, dtype='float32'))
    assert list(split(a))[0][1] is a


def test_budget_fails_explicitly():
    with pytest.raises(RuntimeError, match='BLOCKED'):
        partitions(121 * 16000, 16000)
