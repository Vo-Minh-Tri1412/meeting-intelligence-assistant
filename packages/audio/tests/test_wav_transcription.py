import io
import wave
from types import SimpleNamespace

import numpy as np
import pytest

from meeting_audio.application.wav_reader import open_wav, wav_blocks
from meeting_audio.application.wav_transcription import decode_wav, transcript_segments
from meeting_audio.asr.offline_scheduler import OfflineState
from meeting_audio.settings import AudioSettings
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
    record.offline_error = "Failed to allocate memory for requested buffer"
    with pytest.raises(RuntimeError, match="Not enough memory for S02 transcription at 1.25–3.75"):
        transcript_segments([record], "meeting-a")


@pytest.mark.parametrize("rate", [44100, 48000])
def test_block_resampling_matches_one_pass_through_chunk_boundaries(rate):
    import math

    from scipy.signal import firwin, resample_poly

    rng = np.random.default_rng(19)
    pcm = rng.integers(-10000, 10000, size=(rate * 2 + 71, 2), dtype=np.int16)
    file = io.BytesIO()
    with wave.open(file, "wb") as output:
        output.setnchannels(2)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(pcm.astype("<i2").tobytes())
    payload = file.getvalue()
    settings = AudioSettings(read_block_seconds=0.137)
    with open_wav(payload, settings) as (reader, info):
        chunks = list(wav_blocks(reader, info, settings))
    offset = 0
    for start, samples in chunks:
        assert start == offset
        offset += len(samples)
    divisor = math.gcd(rate, 16000)
    up, down = 16000 // divisor, rate // divisor
    half = 10 * max(up, down)
    kernel = firwin(2 * half + 1, 1 / max(up, down), window=("kaiser", 5.0))
    reference = resample_poly((pcm.astype(np.float32) / 32768).mean(axis=1), up, down, window=kernel)
    np.testing.assert_allclose(np.concatenate([x for _, x in chunks]), reference, atol=1e-7)


def test_three_minute_file_uses_one_session_contiguous_blocks_and_absolute_timeline(tmp_path, monkeypatch):
    from meeting_audio.application import wav_transcription as module

    path = tmp_path / "meeting.wav"
    path.write_bytes(wav_bytes(rate=16000, channels=1, seconds=181))
    instances = []

    class Coordinator:
        def __init__(self):
            self.processed = 0
            self.max_chunk = 0
            self.records = []
            instances.append(self)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def feed_audio(self, audio, first_sample_index):
            assert first_sample_index == self.processed
            self.processed += len(audio)
            self.max_chunk = max(self.max_chunk, len(audio))

        def get_all_utterances(self):
            return self.records

        def flush(self):
            self.records = [SimpleNamespace(
                utterance_id=7, segment_audio=SimpleNamespace(segment=VADSegment(179, 181)),
                offline_state=OfflineState.COMPLETED, effective_text="Chốt lịch họp tuần sau.",
                effective_revision=SimpleNamespace(sequence_number=2),
            )]

        def release_completed_audio(self, identifier):
            assert identifier == 7
            self.records[0].segment_audio = None

    monkeypatch.setattr(module, "create_canonical_coordinator", lambda *_, **__: Coordinator())
    segments = module.transcribe_wav(path, "long-meeting")
    assert len(instances) == 1
    assert instances[0].processed == 181 * 16000
    assert instances[0].max_chunk <= 10 * 16000
    assert segments[0].end_ms == 181000 and segments[0].start_ms == 179000
    assert instances[0].records[0].segment_audio is None


def test_duration_and_upload_budgets_are_configurable():
    payload = wav_bytes(rate=8000, channels=1, seconds=1)
    with pytest.raises(ValueError, match="giới hạn đã cấu hình"):
        decode_wav(payload, AudioSettings(max_duration_seconds=0.5))
    with pytest.raises(ValueError, match="byte"):
        decode_wav(payload, AudioSettings(max_upload_bytes=64))
