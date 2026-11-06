"""Synthetic human actions only; never save verdicts against the real D1 queue."""

import csv
import io
import json
import os
import sqlite3
import stat
import subprocess
import unicodedata

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

import apps.dataset_review.catalog as catalog_module
from apps.dataset_review.app import create_app
from apps.dataset_review.catalog import Catalog, DataError, digest


def write_jsonl(path, rows):
    path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows)+"\n", encoding="utf-8")


@pytest.fixture
def fixture_data(tmp_path):
    return make_fixture(tmp_path)


def make_fixture(tmp_path):
    source, audit = tmp_path/"source", tmp_path/"audit"
    source.mkdir(parents=True)
    audit.mkdir()
    roots = tmp_path/"roots.json"
    roots.write_text(json.dumps({"roots": {"data": str(source)}}), encoding="utf-8")
    inventory, queue, annotations, lines = [], [], [], []
    for index in range(24):
        name = f"sample_{index:02}.wav"
        path = source/name
        if index == 23:
            path.write_bytes(b"not a valid audio file")
        else:
            sf.write(path, np.sin(np.arange(3200)*(index+1)*.03)*.12, 16000)
        identity = "data:"+name
        flags = (["SAME_AUDIO_CONFLICTING_TRANSCRIPT_REFERENCES"] if index < 5 else
                 ["PCM_HASH_DISAGREEMENT_ACROSS_AUDIT_RUNS"] if index == 5 else
                 ["FILE_SCOPED_CODEC_RECOVERY_DIAGNOSTICS"] if index < 10 else
                 ["NO_SPEECH_LABEL_REQUIRES_LISTENING"] if index < 15 else
                 ["MISSING_TRANSCRIPT"] if index == 18 else ["DECODE_FAILED"] if index == 23 else [])
        row = {"id": identity, "root": "data", "path": name, "sha256": digest(path.read_bytes()),
               "kind": "audio", "dataset": "SYNTHETIC_FIXTURE_ONLY", "warnings": flags,
               "audio": {"duration_s": .2}, "decision": "CONDITIONALLY_USABLE"}
        inventory.append(row)
        refs = []
        for variant in range(2 if index < 5 else 1):
            text = f"Xin chào, tiếng Việt số {index}." if variant == 0 else '<img src=x onerror="alert(1)"> Bản khác.'
            lines.append(f"{name}|{text}|0.0-0.2")
            annotation = {"source": "data:transcriptAll.txt", "line": len(lines), "filename": name,
                          "target": identity, "raw_text_sha256": digest(text.encode())}
            annotations.append(annotation)
            if index != 18:
                refs.append({k: annotation[k] for k in ("source", "line", "raw_text_sha256")})
        queue.append({"id": identity, "warnings": flags, "transcript_references": refs[:1],
                      "conflicting_reference_locations": refs[1:]})
    transcript = source/"transcriptAll.txt"
    transcript.write_text("\n".join(lines)+"\n", encoding="utf-8")
    inventory.append({"id": "data:transcriptAll.txt", "root": "data", "path": "transcriptAll.txt", "kind": "metadata", "sha256": digest(transcript.read_bytes())})
    write_jsonl(audit/"audited_inventory.jsonl", inventory)
    write_jsonl(audit/"audited_review_queue.jsonl", queue)
    write_jsonl(audit/"annotations.jsonl", annotations)
    return {"source": source, "audit": audit, "config": roots, "db": tmp_path/"reviews/reviews.sqlite"}


def make_app(data):
    return create_app(data["audit"], data["config"], data["db"])


def client(data):
    result = TestClient(make_app(data), base_url="http://127.0.0.1")
    result.headers["x-review-token"] = result.get("/api/bootstrap").json()["csrf_token"]
    return result


def get_item(http, number=0):
    tokens = http.get("/api/sets/full").json()["tokens"]
    return http.get("/api/items/"+tokens[number]).json()


def payload(item, verdict="OTHER", **kwargs):
    return {"set_id": "full", "verdict": verdict, "custom_response": "Tự nhập: giữ nguyên tiếng Việt!\n  ",
            "notes": "Ghi chú độc lập.", "selected_reference_key": item["references"][0]["key"] if item["references"] else None,
            "context_hash": item["context_hash"], "expected_revision": item["review"]["revision"] if item["review"] else 0, **kwargs}


def test_d2_loading_join_selection_and_conflicts(fixture_data):
    a = make_app(fixture_data).state.catalog
    b = make_app(fixture_data).state.catalog
    assert a.sets == b.sets
    assert len(a.sets["starter"]) == 20
    assert a.selection["composition"] == dict.fromkeys(["conflict", "suspicious_audio", "no_speech_annotation", "general_control"], 5)
    assert a.selection["no_duplicate_starter_audio"]
    assert len(a.selection["starter_items"]) == 20
    assert all(r['source_audio_sha256'] == a.records[r['id']]['sha256'] for r in a.selection['starter_items'])
    item = a.item(digest(b"data:sample_00.wav"))
    assert len(item["references"]) == 2
    assert item["references"][0]["text"] == "Xin chào, tiếng Việt số 0."
    assert item["references"][1]["text"].startswith("<img")
    assert all(r["d1_match"] for r in item["references"])
    assert a.item(digest(b"data:sample_18.wav"))["references"] == []


def test_d2_exact_audio_ranges_and_invalid_audio(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    expected = (fixture_data["source"]/"sample_00.wav").read_bytes()
    url = "/api/audio/"+item["token"]
    assert http.get(url).content == expected
    response = http.get(url, headers={"range": "bytes=10-99"})
    assert response.status_code == 206 and response.content == expected[10:100]
    assert response.headers["content-range"] == f"bytes 10-99/{len(expected)}"
    assert http.get(url, headers={"range": "bytes=-10"}).content == expected[-10:]
    for value in ["bytes=999999-", "bytes=3-1", "bytes=-0", "bytes=a-b", "bytes=0-1,2-3"]:
        assert http.get(url, headers={"range": value}).status_code == 416
    bad = get_item(http, 23)
    assert http.get('/api/audio/'+bad['token']).content == b"not a valid audio file"
    assert http.post('/api/reviews/'+bad['token'], json=payload(bad, "UNCERTAIN")).status_code == 200
    assert len(http.get('/api/export/json').json()) == 1


@pytest.mark.parametrize("verdict", ["MATCH", "MISMATCH", "UNCERTAIN", "OTHER"])
def test_d2_four_verdicts_unicode_resume_edit_no_duplicates(fixture_data, verdict):
    http = client(fixture_data)
    item = get_item(http)
    data = payload(item, verdict)
    assert http.post('/api/reviews/'+item['token'], json=data).status_code == 200
    restarted = client(fixture_data)
    saved = get_item(restarted)
    assert saved["review"]["custom_response"] == data["custom_response"]
    assert saved["review"]["verdict"] == verdict
    assert not saved["stale"]
    assert restarted.get('/api/sets/full').json()["resume"] == item['token']
    edited_custom = data["custom_response"]+"Đã sửa khi mở lại." if verdict == "OTHER" else data["custom_response"]
    second = payload(saved, "OTHER" if verdict == "OTHER" else "MISMATCH", notes="Sửa ghi chú, giữ câu trả lời D.", custom_response=edited_custom)
    result = restarted.post('/api/reviews/'+item['token'], json=second)
    assert result.status_code == 200 and result.json()["revision"] == 2
    assert result.json()["custom_response"] == edited_custom
    assert len(restarted.get('/api/export/json').json()) == 1
    assert restarted.post('/api/reviews/'+item['token'], json=second).status_code == 409


def test_d2_other_required_and_no_automatic_review(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    http.get('/api/audio/'+item['token'])
    assert http.get('/api/export/json').json() == []
    assert http.post('/api/reviews/'+item['token'], json=payload(item, custom_response=" \n ")).status_code == 422
    assert http.get('/api/export/json').json() == []
    missing = get_item(http, 18)
    assert http.post('/api/reviews/'+missing['token'], json=payload(missing, "MATCH")).status_code == 422
    assert http.post('/api/reviews/'+missing['token'], json=payload(missing, "OTHER")).status_code == 200


def test_d2_export_raw_json_and_spreadsheet_safe_csv(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    original = " \t=HYPERLINK(\"https://example.invalid\",\"Tiếng Việt\")\n"
    data = payload(item, custom_response=original, notes="@SUM(1+1)")
    assert http.post('/api/reviews/'+item['token'], json=data).status_code == 200
    assert http.get('/api/export/json').json()[0]['custom_response'] == original
    record = json.loads(http.get('/api/export/jsonl').text)
    assert record['custom_response'] == original and record['notes'] == data['notes']
    csv_text = http.get('/api/export/csv').content.decode('utf-8-sig')
    row = list(csv.DictReader(io.StringIO(csv_text)))[0]
    assert row['custom_response'] == "'"+original and row['notes'] == "'"+data['notes']


@pytest.mark.parametrize("change", ["audio", "reference"])
def test_d2_stale_source_and_references_not_silently_applied(fixture_data, change):
    http = client(fixture_data)
    item = get_item(http)
    http.post('/api/reviews/'+item['token'], json=payload(item))
    if change == "audio":
        with (fixture_data['source']/'sample_00.wav').open('ab') as handle:
            handle.write(b'changed')
    else:
        path = fixture_data['source']/'transcriptAll.txt'
        path.write_text(path.read_text(encoding='utf-8').replace("Xin chào, tiếng Việt số 0.", "Nội dung đã đổi."), encoding='utf-8')
    updated = get_item(http)
    assert updated['stale'] and updated['review']['verdict'] == 'OTHER'
    assert http.post('/api/reviews/'+item['token'], json=payload(item)).status_code == 409
    if change == 'audio':
        assert updated['audio_error'] and http.get('/api/audio/'+item['token']).status_code == 409
    else:
        assert not updated['references'][0]['d1_match']
    assert http.get('/api/export/json').json()[0]['potentially_stale']


def test_d2_transaction_failure_rolls_back_and_retry_keeps_input(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    with sqlite3.connect(fixture_data['db']) as db:
        db.execute("CREATE TRIGGER fail_position BEFORE INSERT ON positions BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END")
    assert http.post('/api/reviews/'+item['token'], json=payload(item)).status_code == 503
    assert http.get('/api/export/json').json() == []
    with sqlite3.connect(fixture_data['db']) as db:
        db.execute('DROP TRIGGER fail_position')
    assert http.post('/api/reviews/'+item['token'], json=payload(item)).status_code == 200


def test_d2_paths_hosts_origins_csrf_and_escaped_ui(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    for path in ['/api/audio/..%2Fsecret', '/api/audio/unknown', '/static/../../roots.json']:
        assert http.get(path).status_code in (404, 409)
    assert http.get('/api/bootstrap', headers={'host': 'evil.example'}).status_code == 400
    assert http.get('/api/bootstrap', headers={'host': 'testserver'}).status_code == 400
    assert http.get('/api/bootstrap', headers={'origin': 'https://evil.example'}).status_code == 403
    assert http.post('/api/reviews/'+item['token'], json=payload(item), headers={'x-review-token': 'wrong'}).status_code == 403
    assert http.post('/api/reviews/'+item['token'], json=payload(item), headers={'origin': 'https://evil.example'}).status_code == 403
    assert "frame-ancestors 'none'" in http.get('/').headers['content-security-policy']
    script = http.get('/app.js').text
    assert 'textContent=reference.text' in script and '.innerHTML' not in script
    assert "beforeunload" in script and 'canLeave' in script
    catalog = http.app.state.catalog
    catalog.records[item['sample_id']]['path'] = '../../secret.txt'
    with pytest.raises(DataError):
        catalog.scoped_read(item['sample_id'])


def test_d2_junction_escape_rejected(fixture_data, tmp_path):
    outside = tmp_path/'outside'
    outside.mkdir()
    (outside/'secret.wav').write_bytes(b'not authorized')
    link = fixture_data['source']/'escape'
    if os.name == 'nt':
        result = subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(outside)], capture_output=True)
        assert result.returncode == 0
    else:
        link.symlink_to(outside, target_is_directory=True)
    catalog = Catalog(fixture_data['audit'], fixture_data['config'])
    identity = next(iter(catalog.records))
    catalog.records[identity]['path'] = 'escape/secret.wav'
    with pytest.raises(DataError, match='junction'):
        catalog.scoped_read(identity)


def test_d2_source_and_d1_unchanged_and_output_guard(fixture_data):
    files = [p for folder in ['source', 'audit'] for p in fixture_data[folder].rglob('*') if p.is_file()]
    before = {p: digest(p.read_bytes()) for p in files}
    http = client(fixture_data)
    item = get_item(http)
    http.post('/api/reviews/'+item['token'], json=payload(item))
    assert before == {p: digest(p.read_bytes()) for p in files}
    for path in [fixture_data['source']/'new.sqlite', fixture_data['audit']/'new.sqlite']:
        with pytest.raises(DataError):
            create_app(fixture_data['audit'], fixture_data['config'], path)


def test_d2_handle_race_and_symlink_mode_rejected(fixture_data, monkeypatch):
    catalog = Catalog(fixture_data['audit'], fixture_data['config'])
    identity = next(iter(catalog.records))
    monkeypatch.setattr(catalog_module, 'opened_path', lambda handle: fixture_data['source'].parent/'outside.wav')
    with pytest.raises(DataError, match='File đã mở'):
        catalog.scoped_read(identity)
    monkeypatch.undo()
    original = type(fixture_data['source']).lstat
    target = fixture_data['source']/'sample_00.wav'
    def fake_lstat(path, *args, **kwargs):
        if path == target:
            class LinkInfo:
                st_mode = stat.S_IFLNK
            return LinkInfo()
        return original(path, *args, **kwargs)
    monkeypatch.setattr(type(target), 'lstat', fake_lstat)
    with pytest.raises(DataError, match='junction'):
        catalog.scoped_read('data:sample_00.wav')


def test_d2_missing_file_hash_basis_and_raw_nfd_preserved(fixture_data):
    http = client(fixture_data)
    (fixture_data['source']/'sample_00.wav').unlink()
    item = get_item(http)
    text = unicodedata.normalize('NFD', 'Tiếng Việt: giữ dấu, không chuẩn hóa!')
    response = http.post('/api/reviews/'+item['token'], json=payload(item, custom_response=text))
    assert response.status_code == 200
    assert response.json()['source_audio_sha256'] == item['d1_audio_sha256']
    assert response.json()['audio_hash_basis'] == 'D1_MANIFEST_SOURCE_UNREADABLE'
    assert response.json()['custom_response'] == text


def test_d2_switch_sets_uses_same_review_without_duplicate_record(fixture_data):
    http = client(fixture_data)
    item = get_item(http)
    http.post('/api/reviews/'+item['token'], json=payload(item))
    assert http.get('/api/sets/starter').json()['saved_count'] == 1
    loaded = get_item(http)
    result = http.post('/api/reviews/'+item['token'], json=payload(loaded, set_id='starter'))
    assert result.status_code == 200 and result.json()['review_set_id'] == 'starter'
    assert len(http.get('/api/export/json').json()) == 1
