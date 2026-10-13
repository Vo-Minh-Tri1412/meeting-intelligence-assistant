"""Foundation checks; no external provider calls."""

import importlib

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from meeting_api.main import create_app
from meeting_api.settings import Settings


def test_all_workspace_namespaces_are_importable():
    for name in [
        "meeting_api", "meeting_audio", "meeting_intelligence",
        "meeting_workspace", "meeting_contracts",
    ]:
        assert importlib.import_module(name) is not None


def test_health_is_available_without_provider_credentials(monkeypatch):
    for key in ["FAST_LLM_MODEL", "DEEP_LLM_MODEL", "FAST_LLM_PROVIDER", "DEEP_LLM_PROVIDER"]:
        monkeypatch.delenv(key, raising=False)
    settings = Settings(_env_file=None)
    response = TestClient(create_app(settings)).get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "foundation_ready"
    assert response.json()["llm_profiles_configured"] is False
    assert response.json()["inference_implemented"] is False


def test_configured_profiles_are_distinct_and_secrets_stay_out_of_health():
    settings = Settings(
        _env_file=None,
        fast_llm_provider="example",
        fast_llm_model="fast-model",
        fast_llm_api_key="fixture-key-not-a-real-credential",
        deep_llm_provider="example",
        deep_llm_model="deep-model",
    )
    payload = TestClient(create_app(settings)).get("/api/health").json()
    assert payload["llm_profiles_configured"] is True
    assert "api_key" not in str(payload)
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            fast_llm_provider="example",
            fast_llm_model="same",
            deep_llm_provider="example",
            deep_llm_model="same",
        )
