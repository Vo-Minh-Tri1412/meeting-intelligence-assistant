import json

import pytest

from experiments.participant_tracks_phase3.batch import guard
from experiments.participant_tracks_phase3.exports import merge, write_transcript


def doc(track='a', text='CAM không đổi 200 nghìn'):
    return {
        'status': 'COMPLETE',
        'meeting_id': 'm',
        'track_id': track,
        'segments': [
            {
                'track_id': track,
                'participant_id': 'owner' + track,
                'source_segment_id': 's1',
                'source_start_sample': 0,
                'source_end_sample': 16000,
                'source_sample_rate': 16000,
                'text': text,
                'revision': 1,
                'audio_source': {'file': track + '/original.wav', 'sha256': 'a' * 64},
                'individual_transcript': track + '/transcript.json',
            }
        ],
    }


def clock(start=0):
    return {
        'status': 'VALIDATED',
        'validation_evidence': {'kind': 'TECHNICAL_KNOWN_CLOCK_NOT_HUMAN'},
        'uncertainty_ns': 100,
        'projection': {
            'anchor_source_sample': 0,
            'anchor_meeting_ns': start,
            'meeting_ns_per_source_sample_numerator': 62500,
            'meeting_ns_per_source_sample_denominator': 1,
        },
    }


def test_merge_preserves_identical_overlapping_text_and_traceability():
    a, b = doc(), doc('b')
    r = merge([a, b], {'a': clock(), 'b': clock(500000000)}, 'm')
    assert r['status'] == 'COMPLETE'
    assert len(r['segments']) == 2
    assert r['segments'][0]['meeting_end_ns'] > r['segments'][1]['meeting_start_ns']
    assert all(x['speaker_id'] is None for x in r['segments'])
    assert all(x['text'] == a['segments'][0]['text'] for x in r['segments'])
    assert len({x['audio_source']['file'] for x in r['segments']}) == 2


def test_unsynchronized_never_fabricates_chronological_merge():
    r = merge([doc()], {}, 'm')
    assert r['status'] == 'BLOCKED_UNVALIDATED_SYNCHRONIZATION'
    assert r['segments'] == []
    assert r['unsynchronized_segments'][0]['meeting_start_ns'] is None


def test_fit_without_validation_evidence_remains_blocked():
    c = clock()
    del c['validation_evidence']
    assert merge([doc()], {'a': c}, 'm')['status'].startswith('BLOCKED')


def test_no_extrapolation_past_validated_audible_events():
    c = clock()
    c.update(valid_source_start_sample=1, valid_source_end_sample=16000)
    r = merge([doc()], {'a': c}, 'm')
    assert r['status'].startswith('BLOCKED')
    assert r['unsynchronized_segments'][0]['meeting_start_ns'] is None


def test_individual_before_merge_json_txt_exact_text(tmp_path):
    d = doc()
    write_transcript(tmp_path, 'transcript', d)
    assert merge([d], {}, 'm')['status'].startswith('BLOCKED')
    j = json.loads((tmp_path / 'transcript.json').read_text(encoding='utf-8'))
    txt = (tmp_path / 'transcript.txt').read_text(encoding='utf-8')
    assert j['segments'][0]['text'] in txt
    assert 'CAM không đổi 200 nghìn' in txt


@pytest.mark.parametrize('n,rate', [(1, 16000), (320000, 16000), (160000, 8000)])
def test_native_request_bound_valid(n, rate):
    guard(n, rate)


@pytest.mark.parametrize('n,rate', [(0, 16000), (320001, 16000), (26624980, 16000), (1000, 48000)])
def test_native_request_bound_fail_before_model(n, rate):
    with pytest.raises(RuntimeError):
        guard(n, rate)
