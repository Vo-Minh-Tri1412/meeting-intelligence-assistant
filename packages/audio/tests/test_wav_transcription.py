import io
import wave
from types import SimpleNamespace

import numpy as np
import pytest

from meeting_audio.application.wav_transcription import decode_wav, transcript_segments
from meeting_audio.asr.offline_scheduler import OfflineState
from meeting_audio.vad.pipeline.contracts import VADSegment


def wav_bytes(rate=48000, channels=2, seconds=0.1):
    data = io.BytesIO()
    samples = np.full((round(rate * seconds), channels), 8192, dtype="<i2")
    with wave.open(data, "wb") as output:
        output.setnchannels(channels)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(samples.tobytes())
    return data.getvalue()


def test_stereo_48k_ingest_preserves_duration_and_normalizes_for_asr():
    audio = decode_wav(wav_bytes())
    assert audio.original_sample_rate == 48000
    assert audio.sample_rate == 16000
    assert len(audio.waveform) == 1600
    assert audio.duration_s == pytest.approx(0.1)
    assert audio.waveform.dtype == np.float32
    assert audio.waveform[100:-100].mean() == pytest.approx(0.25, abs=1e-4)


@pytest.mark.parametrize("data", [b"", b"not a wave", wav_bytes()[:-2]],
                         ids=["empty", "invalid-header", "truncated"])
def test_malformed_or_truncated_wav_is_rejected(data):
    with pytest.raises(ValueError):
        decode_wav(data)


def test_shared_contract_uses_speech_times_revision_and_unknown_speaker():
    record = SimpleNamespace(
        utterance_id=3, segment_audio=SimpleNamespace(segment=VADSegment(1.25, 3.75)),
        offline_state=OfflineState.COMPLETED, effective_text="Mai nộp báo cáo.",
        effective_revision=SimpleNamespace(sequence_number=4),
    )
    segment = transcript_segments([record], "meeting-a")[0]
    assert (segment.start_ms, segment.end_ms) == (1250, 3750)
    assert (segment.segment_id, segment.sequence, segment.revision) == ("segment-000003", 3, 4)
    assert segment.speaker_id is None
    assert segment.is_final
    record.offline_state = OfflineState.FAILED
    with pytest.raises(RuntimeError, match="S02"):
        transcript_segments([record], "meeting-a")
