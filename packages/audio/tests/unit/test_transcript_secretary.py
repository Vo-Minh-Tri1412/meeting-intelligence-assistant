import asyncio
import sqlite3
import threading

import pytest

from meeting_audio.application.transcript_secretary import SecretarySink, TranscriptSecretary
from meeting_contracts.models.transcript import TranscriptSegment


def segment(**kw):
    return TranscriptSegment.model_validate(
        dict(
            meeting_id="meeting",
            segment_id="stream1:1",
            sequence=1,
            revision=1,
            start_ms=100,
            end_ms=500,
            speaker_id=None,
            text="Xin chào Việt Nam.",
            is_final=True,
        )
        | kw
    )


@pytest.fixture
def store(tmp_path):
    return TranscriptSecretary(tmp_path / "store.sqlite", tmp_path / "exports")


def test_duplicate_restart_revision_and_stale_preserve_exact_identity(store):
    s = segment()
    assert store.accept(s) == "committed_final"
    for _ in range(100):
        assert store.accept(s) == "duplicate"
    first = store.export("meeting").read_text(encoding="utf8")
    assert first.count(s.text) == 1
    store.close()
    again = TranscriptSecretary(store.database, store.export_directory)
    assert again.accept(s) == "duplicate"
    assert again.accept(segment(revision=2, text="Nội dung đã sửa.")) == "committed_final"
    assert again.accept(s) == "stale"
    result = again.export("meeting").read_text(encoding="utf8")
    assert result.count("Nội dung đã sửa.") == 1 and s.text not in result
    with sqlite3.connect(store.database) as db:
        assert db.execute("SELECT count(*) FROM finals").fetchone()[0] == 1


def test_identical_text_distinct_streams_meetings_unicode_and_nullable_end(store):
    for value in [
        segment(),
        segment(segment_id="stream2:1", sequence=5, start_ms=800, end_ms=None),
        segment(meeting_id="other", text="Tiếng Việt ' \" <>&\nDòng hai."),
    ]:
        store.accept(value)
    text = store.export("meeting").read_text(encoding="utf8")
    assert text.count("Xin chào Việt Nam.") == 2
    assert "?" in text and "speaker-id" not in text
    assert "Dòng hai" in store.export("other").read_text(encoding="utf8")


def test_provisional_conflict_sequence_and_final_revision_rules(store):
    store.accept(segment(is_final=False))
    assert "Xin chào" not in store.export("meeting").read_text(encoding="utf8")
    with pytest.raises(ValueError):
        store.accept(segment(text="conflict"))
    with pytest.raises(ValueError):
        store.accept(segment(revision=2, sequence=8))
    store.accept(segment(revision=2))
    assert store.accept(segment(is_final=False)) == "stale"
    with pytest.raises(ValueError):
        store.accept(segment(revision=3, is_final=False))
    store.accept(segment(revision=3, text="final revision"))
    assert "final revision" in store.export("meeting").read_text(encoding="utf8")


def test_export_failure_does_not_destroy_good_snapshot_or_commit(store, monkeypatch):
    store.accept(segment())
    path = store.export("meeting")
    old = path.read_bytes()
    store.accept(segment(revision=2, text="New final"))

    def fail(*args):
        raise OSError("interrupted replacement")

    with monkeypatch.context() as patch:
        patch.setattr("meeting_audio.application.transcript_secretary.os.replace", fail)
        with pytest.raises(OSError):
            store.export("meeting")
    assert path.read_bytes() == old
    assert "New final" in store.export("meeting").read_text(encoding="utf8")


def test_hundreds_of_segments_path_safety_and_order(store):
    for i in range(250):
        store.accept(segment(segment_id=f"s:{i}", sequence=i * 2, start_ms=i * 1000, end_ms=None))
    store.accept(segment(meeting_id="../not-an-export-path"))
    text = store.export("meeting").read_text(encoding="utf8")
    assert text.count("Xin chào Việt Nam.") == 250
    assert store.export("../not-an-export-path").parent == store.export_directory


@pytest.mark.asyncio
async def test_cancelled_accept_finishes_commit_before_export(store, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    original = store.accept

    def slow(value):
        entered.set()
        assert release.wait(5)
        return original(value)

    monkeypatch.setattr(store, "accept", slow)
    sink = SecretarySink(store)
    task = asyncio.create_task(sink(segment()))
    assert await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    closing = asyncio.create_task(sink.close())
    await asyncio.sleep(0)
    assert not closing.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    paths = await closing
    assert paths and "Xin chào" in paths[0].read_text(encoding="utf8")


@pytest.mark.asyncio
async def test_persistence_failure_and_ui_failure_have_separate_ack(store, monkeypatch):
    async def fail_ui(value):
        raise RuntimeError("UI down")

    sink = SecretarySink(store, fail_ui)
    with pytest.raises(RuntimeError):
        await sink(segment())
    assert store.accept(segment()) == "duplicate"

    def unavailable(value):
        raise sqlite3.OperationalError("database unavailable")

    monkeypatch.setattr(store, "accept", unavailable)
    with pytest.raises(sqlite3.OperationalError):
        await sink(segment(segment_id="new"))


@pytest.mark.asyncio
async def test_real_f1_fixture_boundary_to_sqlite_and_export(store):
    from packages.audio.tests.integration.test_f1_five_sp import native_path, speech

    pipeline, output = native_path()
    original = pipeline.binding.sink
    sink = SecretarySink(store, original)
    pipeline.binding.sink = sink
    x = speech()
    await pipeline.feed(x, first_sample_index=0)
    await pipeline.close()
    paths = await sink.close()
    assert paths and output
    text = paths[0].read_text(encoding="utf8")
    assert "Xin chào, đây là toàn bộ câu." in text
    assert pipeline.source.cursor == len(x)
