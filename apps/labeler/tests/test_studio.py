"""Fictional conversations only; no live LLM calls and no training."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings
from meeting_labeler import ai
from meeting_labeler.exporter import export_snapshot, router_records
from meeting_labeler.importers import make_conversation, transcript_turns
from meeting_labeler.models import AISuggestion, Anchor, ConflictError, Conversation, Turn, position
from meeting_labeler.server import create_app
from meeting_labeler.store import Store


def conversation():
    return Conversation(id="fixture-conversation", source="fictional", source_id="f1",
        source_revision="fixture-v1", title="Fictional meeting", language="vi", split="train",
        turns=[Turn(id="a", speaker="A", text="Chuẩn bị bản nháp."),
               Turn(id="b", speaker="B", text="😀 Tôi nhận phần đó. Phần sau chưa được nghe."),
               Turn(id="c", speaker="A", text="FUTURE_SECRET cuối cuộc họp.")])


@pytest.fixture
def store(tmp_path):
    store = Store(tmp_path / "studio.sqlite3")
    store.import_conversation(conversation())
    return store


def anchor():
    return Anchor(turn_id="b", start=2, end=19)


def test_ai_then_human_edit_and_same_label_confirmation_change_current_origin(store):
    first = store.save("fixture-conversation", anchor(), "deep", origin="ai", actor="fixture-model",
                       reason="AI suggestion", model="fixture-model", prompt_version="fixture")
    human = store.save("fixture-conversation", anchor().model_copy(update={"expected_revision": 1}),
                       "fast", origin="human", actor="Reviewer", reason="Human correction")
    assert first["origin"] == "ai" and human["origin"] == "human"
    assert human["revision"] == 2
    history = store.history("fixture-conversation")
    assert [row["origin"] for row in history] == ["human", "ai"]
    assert history[0]["previous_origin"] == "ai"
    assert history[1]["model"] == "fixture-model"
    reopened = Store(store.path)
    assert reopened.annotations("fixture-conversation")[0]["origin"] == "human"
    assert len(reopened.history("fixture-conversation")) == 2


def test_stale_updates_and_ai_overwrites_do_not_mutate_history(store):
    store.save("fixture-conversation", anchor(), "fast", origin="human", actor="Reviewer")
    with pytest.raises(ConflictError):
        store.save("fixture-conversation", anchor(), "non", origin="human", actor="Stale")
    with pytest.raises(ConflictError):
        store.save("fixture-conversation", anchor().model_copy(update={"expected_revision": 1}),
                   "deep", origin="ai", actor="model")
    assert len(store.history("fixture-conversation")) == 1


def test_non_is_a_real_label_and_removal_keeps_an_event(store):
    store.save("fixture-conversation", anchor(), "non", origin="human", actor="Reviewer")
    assert store.catalog()["human"] == 1
    store.save("fixture-conversation", anchor().model_copy(update={"expected_revision": 1}),
               None, origin="human", actor="Reviewer")
    assert store.catalog()["human"] == 0
    assert len(store.history("fixture-conversation")) == 2


def test_unicode_offsets_prefix_context_and_future_exclusion():
    row = conversation()
    _, context, prefix = position(row, Anchor(turn_id="b", start=0, end=1))
    assert prefix == "😀"
    assert "Chuẩn bị" in context
    assert "FUTURE_SECRET" not in context + prefix
    with pytest.raises(ValueError):
        position(row, Anchor(turn_id="b", start=0, end=999))


def test_export_preserves_ai_history_but_router_defaults_to_human_only(store, tmp_path):
    store.save("fixture-conversation", anchor(), "fast", origin="ai", actor="model")
    store.save("fixture-conversation", anchor().model_copy(update={"expected_revision": 1}),
               "deep", origin="human", actor="Reviewer")
    store.save("fixture-conversation", Anchor(turn_id="a", start=0, end=10),
               "non", origin="ai", actor="model")
    configs = tmp_path / "configs"
    configs.mkdir()
    (configs / "datasets.toml").write_text('[datasets.fictional]\ntraining_allowed=true\n', encoding="utf-8")
    (configs / "annotation.toml").write_text('schema_version="1.0"\n', encoding="utf-8")
    result = export_snapshot(store, tmp_path, register_dvc=False)
    output = Path(result["path"])
    records = [json.loads(line) for line in (output / "router.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(records) == 1
    assert records[0]["reviewed"] and records[0]["annotation"]["origin"] == "human"
    assert (records[0]["call_llm"], records[0]["needs_deep"]) == (1, 1)
    assert "FUTURE_SECRET" not in records[0]["text"] + records[0]["context"]
    assert len((output / "history.jsonl").read_text(encoding="utf-8").splitlines()) == 3
    assert json.loads((output / "manifest.json").read_text())["push_allowed"] is False
    convs, labels, _ = store.snapshot()
    all_rows = router_records(convs, labels, human_only=False)
    assert next(row for row in all_rows if row.annotation["origin"] == "ai").reviewed is False


def test_api_provenance_is_server_assigned_and_csrf_is_rejected(tmp_path):
    app = create_app(database=tmp_path / "api.sqlite3",
                     ai_suggest=lambda *args: (AISuggestion(label="fast", reason="Fixture AI"), "fixture-model"))
    app.state.store.import_conversation(conversation())
    client = TestClient(app)
    response = client.post("/api/conversations/fixture-conversation/ai", json=anchor().model_dump())
    assert response.status_code == 200 and response.json()["origin"] == "ai"
    body = {**anchor().model_dump(), "expected_revision": 1, "label": "fast", "actor": "Reviewer"}
    response = client.put("/api/conversations/fixture-conversation/annotations", json=body)
    assert response.json()["origin"] == "human"
    body["expected_revision"] = 2
    assert client.post("/api/conversations/fixture-conversation/ai", json=anchor().model_copy(
        update={"expected_revision": 2}).model_dump()).status_code == 409
    assert client.put("/api/conversations/fixture-conversation/annotations", json=body,
                      headers={"Origin": "https://outside.example"}).status_code == 403
    body["origin"] = "ai"
    assert client.put("/api/conversations/fixture-conversation/annotations", json=body).status_code == 422


def test_late_ai_response_cannot_overwrite_a_human_change(tmp_path):
    app = None

    def delayed(conversation, request, settings):
        app.state.store.save(conversation.id, request, "non", origin="human", actor="Reviewer")
        return AISuggestion(label="deep", reason="Late suggestion"), "fixture-model"

    app = create_app(database=tmp_path / "race.sqlite3", ai_suggest=delayed)
    app.state.store.import_conversation(conversation())
    response = TestClient(app).post("/api/conversations/fixture-conversation/ai", json=anchor().model_dump())
    assert response.status_code == 409
    assert app.state.store.annotations("fixture-conversation")[0]["origin"] == "human"
    assert len(app.state.store.history("fixture-conversation")) == 1


def test_review_keeps_ai_suggestion_alongside_the_latest_human_label(tmp_path):
    app = create_app(
        database=tmp_path / "review.sqlite3",
        ai_suggest=lambda *args: (
            AISuggestion(label="deep", reason="Fixture suggestion", uncertainty_reason="Check"),
            "fixture-model",
        ),
    )
    app.state.store.import_conversation(conversation())
    client = TestClient(app)
    endpoint = "/api/conversations/fixture-conversation"
    selection = anchor().model_dump()
    assert client.post(f"{endpoint}/ai", json=selection).status_code == 200
    response = client.get("/api/review")
    [item] = response.json()["items"]
    assert (item["label"], item["suggested_label"], item["reviewer"]) == ("deep", "deep", "")
    assert item["prefix"] == conversation().turns[1].text[:selection["end"]]
    assert item["turn_number"] == 2 and item["uncertainty"] == "Check"
    assert "FUTURE_SECRET" not in response.text

    for revision, label in ((1, "fast"), (2, "non")):
        saved = client.put(f"{endpoint}/annotations", json={
            **selection, "expected_revision": revision, "label": label, "actor": "Reviewer",
            "reason": "Fixture correction",
        })
        assert saved.status_code == 200

    [reviewed] = client.get("/api/review").json()["items"]
    assert (reviewed["label"], reviewed["suggested_label"]) == ("non", "deep")
    assert reviewed["reviewer"] == "Reviewer" and reviewed["revision"] == 3
    assert reviewed["suggestion_reason"] == "Fixture suggestion"


def test_ai_failure_does_not_create_a_label(tmp_path):
    def fail(*args):
        raise AgentError("Fixture quota failure")

    app = create_app(database=tmp_path / "failure.sqlite3", ai_suggest=fail)
    app.state.store.import_conversation(conversation())
    assert TestClient(app).post("/api/conversations/fixture-conversation/ai",
                                json=anchor().model_dump()).status_code == 502
    assert app.state.store.annotations("fixture-conversation") == []


def test_ai_prompt_contains_no_future_turns_or_suffix(monkeypatch):
    requests = []

    class FakeClient:
        def __init__(self, **kwargs):
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def generate_content(self, **kwargs):
            requests.append(kwargs)
            return SimpleNamespace(candidates=[SimpleNamespace(finish_reason="STOP")],
                                   text='{"label":"fast","reason":"Fixture AI"}')

    monkeypatch.setattr(ai.genai, "Client", FakeClient)
    ai.suggest(conversation(), Anchor(turn_id="b", start=0, end=1),
               AgentSettings(_env_file=None, gemini_api_key="fixture-key"))
    prompt = json.loads(requests[0]["contents"])
    assert prompt["current_prefix"] == "😀"
    assert "FUTURE_SECRET" not in requests[0]["contents"]
    assert "Phần sau" not in requests[0]["contents"]


def test_transcript_parsing_and_family_splits():
    turns = transcript_turns("**Lan (L):** Xin chào.\n\n**Minh:** Chào Lan.\nDòng tiếp theo.")
    assert turns[0].speaker == "Lan (L)"
    assert "Dòng tiếp" in turns[1].text
    variants = [make_conversation("seadialogues", f"seed:{i}", "fixture", "Fictional", "vi", turns,
                                   group="same-family") for i in range(4)]
    assert len({row.id for row in variants}) == 4
    assert len({row.group_id for row in variants}) == len({row.split for row in variants}) == 1
