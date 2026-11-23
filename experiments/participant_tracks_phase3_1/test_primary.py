import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
from scipy.signal import resample_poly

from experiments.participant_tracks_phase3_1 import resumable_batch
from meeting_api.multitrack_stream import SourceResampler, Track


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


def test_track_diagnostics_keep_source_origin_and_count_only_nonempty_text():
    track = Track(None, {'rate': 48000, 'first': 9600, 'ambient_warmup': True})
    legacy = Track(None, {'rate': 48000, 'first': 0})
    assert not track.vad._adapter._session._est.config.bootstrap_speech_after_silence
    assert legacy.vad._adapter._session._est.config.bootstrap_speech_after_silence

    result = track.process({'first': 9600, 'eof': True})
    assert result == {'rows': [], 'processed': 9600, 'finalized': 9600}
    diagnostics = track.diagnostics([
        {'status': 'FINAL', 'text': ''},
        {'status': 'FINAL', 'text': 'private words'},
        {'status': 'PARTIAL', 'text': 'withdrawn', 'disposition': 'RETRACTED'},
    ])
    assert diagnostics['vad_state'] == 'SILENCE'
    assert diagnostics['source_cursor'] == diagnostics['run_origin_source_sample'] == 9600
    assert diagnostics['active_start_source_sample'] is None
    assert diagnostics['nonempty_final_rows'] == diagnostics['empty_final_rows'] == 1
    assert diagnostics['nonempty_partial_rows'] == 0
    assert 'private words' not in json.dumps(diagnostics)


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


def test_batch_restart_uses_only_sealed_tracks(tmp_path, monkeypatch):
    manifest = {
        'meeting_id': 'fixture',
        'tracks': [{'track_id': tid, 'clock': {}} for tid in ['first', 'second']],
    }
    for t in manifest['tracks']:
        (tmp_path / t['track_id']).mkdir()
    calls = []

    def child(args):
        attempt = Path(args[-1])
        tid = json.loads((attempt / 'input_manifest.json').read_text())['tracks'][0]['track_id']
        calls.append(tid)
        if calls == ['first', 'second']:
            return type('Result', (), {'returncode': 1})()
        doc = {'track_id': tid, 'status': 'COMPLETE', 'segments': []}
        (attempt / tid / 'transcript.json').write_text(json.dumps(doc))
        (attempt / tid / 'transcript.txt').write_text('')
        (attempt / 'native_transcripts.jsonl').write_text(json.dumps({'track_id': tid}) + '\n')
        (attempt / 'batch_result.json').write_text(
            json.dumps({'status': 'COMPLETE', 'tracks': [doc]})
        )
        return type('Result', (), {'returncode': 0})()

    monkeypatch.setattr(resumable_batch.subprocess, 'run', child)
    with pytest.raises(RuntimeError, match='Interrupted native attempt'):
        resumable_batch.run_primary(tmp_path, manifest, Path('mock.py'))
    assert resumable_batch.run_primary(tmp_path, manifest, Path('mock.py')) == 0
    assert calls == ['first', 'second', 'second']
    files = list(tmp_path.glob('*/transcript.json')) + [tmp_path / 'native_transcripts.jsonl']
    before = [hashlib.sha256(p.read_bytes()).digest() for p in files]
    assert resumable_batch.run_primary(tmp_path, manifest, Path('mock.py')) == 0
    assert before == [hashlib.sha256(p.read_bytes()).digest() for p in files]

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
