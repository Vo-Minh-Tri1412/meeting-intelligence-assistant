import hashlib
import json
import zipfile

from experiments.participant_tracks_phase3_1.audit_zip import audit


def fixture_zip(tmp_path, wrong=False):
    audio = b'TECHNICAL_BYTES_ONLY_NOT_REAL_RECORDING'
    row = {
        'track_id': 't',
        'source_segment_id': 'seg',
        'text': 'TECHNICAL_NATIVE_PLACEHOLDER_FOR_REFERENCE_TEST_ONLY',
        'native_result': {'fixture': True},
        'audio_source': {
            'file': 't/original.wav' if wrong else 'audio/t/original.wav',
            'sha256': hashlib.sha256(audio).hexdigest(),
        },
        'individual_transcript': 't/transcript.json',
        'raw_s02_reference': {
            'file': 'native_transcripts.jsonl',
            'track_id': 't',
            'source_segment_id': 'seg',
        },
    }
    entries = {
        'audio/t/original.wav': audio,
        't/transcript.json': json.dumps({'segments': [row]}).encode(),
        't/transcript.txt': row['text'].encode(),
        'native_transcripts.jsonl': json.dumps(row).encode(),
    }
    entries['artifact_manifest.json'] = json.dumps(
        {
            'files': [
                {'file': name, 'sha256': hashlib.sha256(b).hexdigest()}
                for name, b in entries.items()
            ]
        }
    ).encode()
    p = tmp_path / 'technical.zip'
    with zipfile.ZipFile(p, 'w') as z:
        for name, b in entries.items():
            z.writestr(name, b)
    return p


def test_opens_every_referenced_artifact(tmp_path):
    result = audit(fixture_zip(tmp_path))
    assert result['status'] == 'PASS'
    assert result['artifact_references_opened'] >= 10
    assert result['unresolved_references'] == []


def test_detects_original_phase3_audio_prefix_regression(tmp_path):
    result = audit(fixture_zip(tmp_path, True))
    assert result['status'] == 'FAIL'
    assert any(r['reference'] == 't/original.wav' for r in result['unresolved_references'])
