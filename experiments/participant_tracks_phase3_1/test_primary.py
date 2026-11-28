import asyncio
import hashlib
import json

import numpy as np
import pytest
from scipy.signal import resample_poly

from experiments.participant_tracks_phase3_1 import resumable_batch
from meeting_api.multitrack_stream import SourceResampler


@pytest.mark.parametrize('rate', [8000, 16000, 22050, 32000, 44100, 48000, 96000])
def test_streaming_resampler_chunk_invariance(rate):
    audio = np.random.default_rng(732).uniform(-0.3, 0.3, rate + 171).astype('float32')
    r = SourceResampler(rate)
    actual = np.concatenate(
        [
            *(r.push(audio[i : i + 387]) for i in range(0, len(audio), 387)),
            r.push(np.empty(0, dtype='float32'), True),
        ]
    )
    expected = audio if rate == 16000 else resample_poly(audio, r.up, r.down, window=r.kernel)
    np.testing.assert_allclose(actual, expected, atol=2e-6)


def test_cleanup_retains_held_and_unknown_scratch(tmp_path):
    from experiments.participant_tracks_phase3_1.batch_source import (
        clean_interrupted_scratch,
        scratch_lock,
    )

    state = {'tracks': [{'track_id': 'fixture'}], 'job': {'status': 'COMPLETE'}}
    (tmp_path / 'state.json').write_text(json.dumps(state))
    folder = tmp_path / 's02-temp-v1-fixture'
    folder.mkdir()
    (folder / 'marker.json').write_text(json.dumps({'schema': 'mia-s02-scratch-1', 'track': 'fixture'}))
    (folder / 'input.wav').write_bytes(b'generated scratch')
    with scratch_lock(folder):
        assert clean_interrupted_scratch(tmp_path) == 0
    (folder / 'evidence.txt').write_text('retain')
    assert clean_interrupted_scratch(tmp_path) == 0
    (folder / 'evidence.txt').unlink()
    assert clean_interrupted_scratch(tmp_path) == 1
    assert not folder.exists()


def test_batch_restart_uses_only_sealed_tracks(tmp_path):
    manifest = {
        'meeting_id': 'fixture',
        'tracks': [{'track_id': tid, 'clock': {}} for tid in ['first', 'second']],
    }
    for t in manifest['tracks']:
        (tmp_path / t['track_id']).mkdir()
    calls = []

    async def run_attempt(attempt, source_directory):
        assert source_directory.samefile(tmp_path)
        tid = json.loads((attempt / 'input_manifest.json').read_text())['tracks'][0]['track_id']
        calls.append(tid)
        if calls == ['first', 'second']:
            return 1
        doc = {'track_id': tid, 'status': 'COMPLETE', 'segments': []}
        (attempt / tid / 'transcript.json').write_text(json.dumps(doc))
        (attempt / tid / 'transcript.txt').write_text('')
        (attempt / 'native_transcripts.jsonl').write_text(json.dumps({'track_id': tid}) + '\n')
        (attempt / 'batch_result.json').write_text(
            json.dumps({'status': 'COMPLETE', 'tracks': [doc]})
        )
        return 0

    with pytest.raises(RuntimeError, match='Interrupted native attempt'):
        asyncio.run(resumable_batch.run_primary(tmp_path, manifest, run_attempt))
    assert asyncio.run(resumable_batch.run_primary(tmp_path, manifest, run_attempt)) == 0
    assert calls == ['first', 'second', 'second']
    files = list(tmp_path.glob('*/transcript.json')) + [tmp_path / 'native_transcripts.jsonl']
    before = [hashlib.sha256(p.read_bytes()).digest() for p in files]
    assert asyncio.run(resumable_batch.run_primary(tmp_path, manifest, run_attempt)) == 0
    assert before == [hashlib.sha256(p.read_bytes()).digest() for p in files]


def test_primary_batch_reuses_one_s02_backend(tmp_path, monkeypatch):
    from experiments.participant_tracks_phase3 import batch
    from meeting_audio.asr.backends import sherpa_offline, sherpa_streaming

    loaded, closed, decoded = [], [], []

    class Offline:
        backend_name = 'fixture'

        def __init__(self, config):
            loaded.append(self)

        def transcribe(self, request):
            return None

        def close(self):
            closed.append(self)

    def no_s01(*args, **kwargs):
        pytest.fail('Batch must not construct S01')

    async def transcribe(directory, manifest, track, native_file, get_service, source_directory):
        decoded.append(get_service().backend)
        return {'status': 'COMPLETE', 'segments': []}

    monkeypatch.setattr(sherpa_offline, 'SherpaZipformerOfflineBackend', Offline)
    monkeypatch.setattr(sherpa_streaming, 'SherpaZipformerStreamingBackend', no_s01)
    monkeypatch.setattr(batch, 'memory_guard', lambda: (None, lambda: 0))
    monkeypatch.setattr(batch, 'transcribe', transcribe)
    tracks = [
        {'track_id': tid, 'participant_id': tid, 'recording_epoch': tid,
         'clock': {}, 'audio': {'virtual': True}}
        for tid in ['first', 'second']
    ]
    for track in tracks:
        (tmp_path / track['track_id']).mkdir()
    manifest = {'meeting_id': 'fixture', 'primaryCapture': True, 'tracks': tracks}
    (tmp_path / 'input_manifest.json').write_text(json.dumps(manifest), encoding='utf-8')

    assert asyncio.run(batch.run(tmp_path)) == 0
    assert len(loaded) == 1
    assert decoded == loaded * 2
    assert closed == loaded


@pytest.mark.parametrize('virtual', [False, True])
def test_batch_8k_uses_adapter_rate_and_preserves_source_coordinates(tmp_path, virtual):
    import soundfile as sf

    from experiments.participant_tracks_phase3_1.batch_source import open_working
    from meeting_audio.application.wav_reader import wav_blocks
    from meeting_audio.settings import AudioSettings

    path = tmp_path / 'speech.wav'
    pcm = np.random.default_rng(13).integers(-8000, 8000, 8113, dtype=np.int16)
    sf.write(path, pcm, 8000, subtype='PCM_16')
    with open_working(path, {}, virtual) as (reader, info):
        assert (info.original_sample_rate, info.sample_rate, info.frames) == (8000, 16000, len(pcm))
        result = np.concatenate([b for _, b in wav_blocks(reader, info, AudioSettings())])
    np.testing.assert_allclose(result, resample_poly(pcm.astype(np.float32) / 32768, 2, 1), atol=1e-6)
