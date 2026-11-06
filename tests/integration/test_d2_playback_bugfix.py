"""Playback compatibility and UI contracts; no real-data review verdicts."""

import runpy

import pytest
from fastapi.testclient import TestClient

from apps.dataset_review.app import audio_media_type
from apps.dataset_review.catalog import digest


@pytest.mark.parametrize("name", ["clip.mp3", "clip.mp3 1", "clip.mp3 2", "clip.mp3 3", "CLIP.MP3 3"])
def test_mp3_alias_media_types(name):
    assert audio_media_type(name) == "audio/mpeg"


def test_realistic_alias_bytes_ranges_and_signal_metadata(tmp_path):
    fixture = runpy.run_path("tests/integration/test_d2_dataset_review.py")
    data = fixture["make_fixture"](tmp_path)
    app = fixture["make_app"](data)
    catalog = app.state.catalog
    identity = "data:sample_00.wav"
    original = data["source"]/"sample_00.wav"
    raw = original.read_bytes()
    alias = data["source"]/"example.mp3 3"
    alias.write_bytes(raw)  # Endpoint MIME selection only; no decoder claim for this fixture.
    catalog.records[identity]["path"] = alias.name
    catalog.records[identity]["audio"].update(rms=0.0, peak=0.0, quiet_frame_ratio=1.0)
    token = digest(identity.encode())
    with TestClient(app, base_url="http://127.0.0.1") as client:
        response = client.get("/api/audio/"+token)
        assert response.headers["content-type"] == "audio/mpeg"
        assert response.content == raw
        response = client.get("/api/audio/"+token, headers={"range": "bytes=0-31"})
        assert response.status_code == 206 and response.content == raw[:32]
        item = client.get("/api/items/"+token).json()
        assert item["audio_indicators"]["rms"] == 0 and item["audio_indicators"]["peak"] == 0
        assert client.get("/api/export/json").json() == []
    assert original.read_bytes() == raw


def test_playback_states_controls_and_explicit_reference_choice(tmp_path):
    fixture = runpy.run_path("tests/integration/test_d2_dataset_review.py")
    app = fixture["make_app"](fixture["make_fixture"](tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        js = client.get("/app.js").text
        html = client.get("/").text
        for label in ["Audio đang tải.", "Audio sẵn sàng phát.", "Đang phát.", "Tạm dừng.", "Không phát được."]:
            assert label in js
        assert 'available.length===1' in js  # Conflicts do not get an implicit default choice.
        assert 'audio_indicators' in js and 'signalWarning' in js
        assert "'loadedmetadata'" in js  # preload=metadata must not leave the status stuck loading.
        assert 'type="range"' in html and 'id="volume"' in html
        assert 'listening-grid' in html and 'Reference transcript từ nguồn' in html
        assert 'Không thay audio khác' in js
