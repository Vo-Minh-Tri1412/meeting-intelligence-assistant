"""An expired token must build the Drive service after refresh, without a browser."""

import importlib.util
import json
import sys
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

pytest.importorskip("dvc")
pytest.importorskip("pydrive2")

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/configure_dvc_drive.py"


def test_refreshed_credentials_are_authorized_before_folder_verification(tmp_path, monkeypatch, capsys):
    spec = importlib.util.spec_from_file_location("drive_config_refresh", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    (tmp_path / ".dvc").mkdir()
    client = tmp_path / "oauth.json"
    client.write_text(json.dumps({"installed": {"client_id": "fixture-client", "client_secret": "fixture-secret"}}))
    events, written = [], {}

    def endpoint(value):
        return SimpleNamespace(get=lambda **_: SimpleNamespace(execute=lambda: value))

    class Auth:
        def __init__(self, **_):
            self.credentials = object()
            self.access_token_expired = True

        def Refresh(self):
            events.append("refresh")

        def Authorize(self):
            events.append("authorize")
            self.service = SimpleNamespace(
                about=lambda: endpoint({"user": {"emailAddress": "fixture@example.org"}}),
                files=lambda: endpoint({"mimeType": "application/vnd.google-apps.folder",
                                         "capabilities": {"canAddChildren": True}, "title": "fixture"}),
            )

        def SaveCredentialsFile(self, _):
            events.append("save")

    class Config:
        def __init__(self, _):
            pass

        @contextmanager
        def edit(self, level):
            yield written.setdefault(level, {})

    monkeypatch.setattr(module, "GoogleAuth", Auth)
    monkeypatch.setattr(module, "Config", Config)
    monkeypatch.setattr(module, "__file__", str(tmp_path / "scripts/configure_dvc_drive.py"))
    monkeypatch.setattr(sys, "argv", ["configure_dvc_drive.py", "--folder", "ABCDEFGHIJKLMNO",
                                      "--oauth-client-file", str(client), "--expected-email", "fixture@example.org"])
    module.main()
    assert events == ["refresh", "authorize", "save"]
    assert written["repo"]["remote"]["gdrive"]["url"] == "gdrive://ABCDEFGHIJKLMNO"
    assert written["local"]["remote"]["gdrive"]["gdrive_client_secret"] == "fixture-secret"
    assert "fixture-secret" not in capsys.readouterr().out
