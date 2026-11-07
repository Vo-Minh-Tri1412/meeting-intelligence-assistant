"""Deterministic adapter/evaluation tests. Mock runtime is NOT neural evidence."""

import hashlib
from types import SimpleNamespace

import numpy as np
import pytest

from meeting_audio.adapters.diarization.neural_embedding import SherpaOnnxSpeakerEmbeddingExtractor
from meeting_audio.domain.audio_slice import AudioSlice
from meeting_audio.domain.speaker_turn import SpeakerTurn
from scripts.diarization_interview import centered_turns, parse_reference, score


@pytest.fixture
def backend(tmp_path, monkeypatch):
    path = tmp_path/'fixture.onnx'
    path.write_bytes(b'not a real model; mocked runtime only')
    calls = []

    class Runtime:
        dim = 3

        def __init__(self, config):
            self.vector = [0., 3., 4.]
            self.ready = True

        def create_stream(self):
            return SimpleNamespace(accept_waveform=lambda **kw: calls.append(kw),
                                   input_finished=lambda: None)

        def is_ready(self, stream):
            return self.ready

        def compute(self, stream):
            return self.vector

    def config(**kw):
        assert kw['provider'] == 'cpu'
        return SimpleNamespace(validate=lambda: True)

    module = SimpleNamespace(SpeakerEmbeddingExtractor=Runtime,
                             SpeakerEmbeddingExtractorConfig=config, __version__='mock')
    monkeypatch.setattr('meeting_audio.adapters.diarization.neural_embedding.importlib.import_module',
                        lambda name: module)
    return path, hashlib.sha256(path.read_bytes()).hexdigest(), calls


def clip(samples=None, sr=16000):
    samples = np.full(sr*2, .1, np.float32) if samples is None else samples
    return AudioSlice(samples, sr, 0, round(len(samples)*1000/sr))


def test_explicit_loader_and_normalized_output(backend):
    path, digest, calls = backend
    extractor = SherpaOnnxSpeakerEmbeddingExtractor(path, expected_sha256=digest)
    result = extractor.extract(clip())
    np.testing.assert_allclose(result.vector, [0, .6, .8])
    assert result.vector.dtype == np.float32
    assert extractor.inference_calls == 1
    assert extractor.last_diagnostic.executed_backend == 'sherpa_onnx_cpu'
    assert calls[0]['sample_rate'] == 16000


@pytest.mark.parametrize('kind', ['missing', 'corrupt', 'bad_digest', 'short_floor', 'threads'])
def test_assets_and_options_fail_closed(backend, kind):
    path, digest, _ = backend
    options = {}
    if kind == 'missing':
        path = path.with_name('missing.onnx')
    if kind == 'corrupt':
        path.write_bytes(b'changed')
    if kind == 'bad_digest':
        digest = 'bad'
    if kind == 'short_floor':
        options['min_speech_ms'] = 500
    if kind == 'threads':
        options['num_threads'] = 0
    with pytest.raises((FileNotFoundError, ValueError)):
        SherpaOnnxSpeakerEmbeddingExtractor(path, expected_sha256=digest, **options)


@pytest.mark.parametrize('samples', [np.zeros(32000, np.float32), np.full(1600, .1, np.float32)])
def test_silence_and_short_never_compute(backend, samples):
    path, digest, calls = backend
    extractor = SherpaOnnxSpeakerEmbeddingExtractor(path, expected_sha256=digest)
    assert extractor.extract(clip(samples)) is None
    assert not calls and extractor.inference_calls == 0


@pytest.mark.parametrize('kind', ['nan_audio', 'rate', 'not_ready', 'nan_vector', 'shape', 'zero', 'failure'])
def test_runtime_and_input_errors_do_not_fallback(backend, kind):
    path, digest, _ = backend
    extractor = SherpaOnnxSpeakerEmbeddingExtractor(path, expected_sha256=digest)
    audio = clip()
    if kind == 'nan_audio':
        audio = clip(np.full(32000, np.nan, np.float32))
    if kind == 'rate':
        audio = clip(sr=8000)
    if kind == 'not_ready':
        extractor._runtime.ready = False
    if kind in ('nan_vector', 'shape', 'zero'):
        extractor._runtime.vector = {'nan_vector':[np.nan, 0, 1],
                                     'shape':[1, 0], 'zero':[0, 0, 0]}[kind]
    if kind == 'failure':
        def fail(stream):
            raise RuntimeError('fixture compute failed')
        extractor._runtime.compute = fail
    with pytest.raises((ValueError, RuntimeError)):
        extractor.extract(audio)
    assert extractor.last_diagnostic.status == 'error'


def test_reference_bom_header_overlap_short_and_invalid(tmp_path):
    path = tmp_path/'labels.txt'
    path.write_text('start_s,end_s,speaker_id\n1,2,A\n1.5,2.5,B\n'
                    '153.09,153.16,A\n3,3,A\n-1,1,A\n2,999,B\n4,5,C\n', encoding='utf-8-sig')
    rows, invalid, header = parse_reference(path, 164.4)
    assert header and len(rows) == 3 and len(invalid) == 4
    assert rows[-1]['end_s']-rows[-1]['start_s'] == pytest.approx(.07)


def test_global_mapping_cannot_remap_a_merged_speaker_per_turn():
    reference = [dict(start_s=0, end_s=2, speaker_id='A', line=1),
                 dict(start_s=3, end_s=4, speaker_id='B', line=2)]
    result = score(reference, [SpeakerTurn(0, 4000, 'one', 1)])
    assert result['correct_s'] == 2 and result['incorrect_s'] == 1
    assert result['labeled_union_s'] == 3  # Unannotated gap is not silence.


def test_overlap_denominator_and_unmapped_cluster_are_explicit():
    reference = [dict(start_s=0, end_s=2, speaker_id='A', line=1),
                 dict(start_s=1, end_s=3, speaker_id='B', line=2)]
    result = score(reference, [SpeakerTurn(0, 3000, 'one', 1)])
    assert result['reference_speaker_seconds'] == 4
    assert result['overlap_s'] == 1 and result['unknown_s'] == 1
    assert result['correct_s']+result['incorrect_s']+result['unknown_s'] == 4
    turns = [SpeakerTurn(0, 1000, 'one', 1), SpeakerTurn(1000, 2000, 'two', 1),
             SpeakerTurn(2000, 3000, 'three', 1)]
    assert score(reference, turns)['incorrect_s'] >= 1


def test_cache_projection_preserves_order_and_explicit_unknown():
    rows = [dict(start_ms=i*250, end_ms=i*250+2000, present=i != 1,
                 speech_duration_ms=1500, confidence=1) for i in range(3)]
    turns = centered_turns(rows, [np.array([1., 0.])]*3)
    assert turns[1].speaker_id is None
    assert all(a.end_ms == b.start_ms for a, b in zip(turns, turns[1:]))
    assert turns[0].start_ms == 0 and turns[-1].end_ms == 2500
