"""Open every defined ZIP artifact reference, validate native row/audio traceability."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path

REFERENCE_KEYS = {
    'individual_transcript',
    'transcript_file',
    'transcript_txt_file',
    'capture_manifest',
}


def audit(archive):
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        names = set(z.namelist())
        checked = []
        failures = []

        def reference(value, origin):
            if (
                not isinstance(value, str)
                or value.startswith('/')
                or '\\' in value
                or '..' in value.split('/')
                or value not in names
            ):
                failures.append({'document': origin, 'reference': value})
                return
            z.open(value).close()
            checked.append(value)

        def walk(obj, origin, key=''):
            if isinstance(obj, list):
                for x in obj:
                    walk(x, origin, key)
            elif isinstance(obj, dict):
                for k, v in obj.items():
                    if k in REFERENCE_KEYS:
                        reference(v, origin)
                    elif k == 'file' and key in {
                        'audio_source',
                        'audio',
                        'raw_s02_reference',
                        'chunks',
                        'files',
                    }:
                        reference(v, origin)
                    else:
                        walk(v, origin, k)

        for name in names:
            if name.endswith('.json'):
                walk(json.loads(z.read(name)), name)
            elif name.endswith('.jsonl'):
                for line in z.read(name).decode('utf-8').splitlines():
                    if line:
                        walk(json.loads(line), name)
        manifest = json.loads(z.read('artifact_manifest.json'))
        for entry in manifest['files']:
            assert hashlib.sha256(z.read(entry['file'])).hexdigest() == entry['sha256']
        if 'native_transcripts.jsonl' in names:
            native = [
                json.loads(s) for s in z.read('native_transcripts.jsonl').decode().splitlines() if s
            ]
            identities = {(r['track_id'], r['source_segment_id']): r for r in native}
            assert len(identities) == len(native), 'Duplicate native row identity'

            def verify_row(row, origin):
                ref = row.get('raw_s02_reference')
                if ref:
                    assert ref['file'] == 'native_transcripts.jsonl'
                    assert (ref['track_id'], ref['source_segment_id']) == (
                        row['track_id'],
                        row['source_segment_id'],
                    )
                canonical = identities[(row['track_id'], row['source_segment_id'])]
                assert (
                    canonical['native_result'] == row['native_result']
                    and canonical['text'] == row['text']
                ), origin
                if row['audio_source']['file'] in names:
                    assert (
                        hashlib.sha256(z.read(row['audio_source']['file'])).hexdigest()
                        == row['audio_source']['sha256']
                    )

            for name in names:
                if name.endswith('/transcript.json'):
                    d = json.loads(z.read(name))
                    txt = z.read(name[:-5] + '.txt').decode('utf-8')
                    for row in d['segments']:
                        assert row['text'] in txt
                        verify_row(row, name)
                elif (
                    name == 'merged_transcript.json'
                    or name.startswith('synchronization/merged-revision-')
                    and name.endswith('.json')
                ):
                    d = json.loads(z.read(name))
                    for row in d['segments'] + d['unsynchronized_segments']:
                        verify_row(row, name)
        return {
            'archive': str(archive),
            'zip_entries': len(names),
            'artifact_references_opened': len(checked),
            'unresolved_references': failures,
            'status': 'FAIL' if failures else 'PASS',
        }


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('archive', type=Path)
    p.add_argument('--report', type=Path)
    a = p.parse_args()
    r = audit(a.archive)
    print(json.dumps({k: (len(v) if k == 'unresolved_references' else v) for k, v in r.items()}))
    if a.report:
        a.report.write_text(json.dumps(r, indent=2), encoding='utf-8')
    raise SystemExit(r['status'] != 'PASS')
