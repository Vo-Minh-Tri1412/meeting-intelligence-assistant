"""SQLite current labels and append-only history, changed atomically with optimistic locking."""

import hashlib
import json
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from meeting_labeler.models import Anchor, ConflictError, Conversation, Label, position


class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL,
                    language TEXT NOT NULL, split TEXT NOT NULL, content TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS annotations (
                    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
                    turn_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
                    revision INTEGER NOT NULL, label TEXT, origin TEXT NOT NULL,
                    actor TEXT NOT NULL, reason TEXT NOT NULL, model TEXT NOT NULL,
                    prompt_version TEXT NOT NULL, updated_at TEXT NOT NULL,
                    UNIQUE(conversation_id, turn_id, end));
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, annotation_id TEXT NOT NULL,
                    conversation_id TEXT NOT NULL, payload TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS event_conv ON events(conversation_id,id);
                CREATE INDEX IF NOT EXISTS ann_conv ON annotations(conversation_id);
                CREATE INDEX IF NOT EXISTS conv_source ON conversations(source,title);
            """)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def import_conversation(self, conversation: Conversation) -> bool:
        content = conversation.model_dump_json()
        with self.connect() as db:
            old = db.execute("SELECT content FROM conversations WHERE id=?", (conversation.id,)).fetchone()
            if old:
                if old["content"] != content:
                    raise ValueError("Conversation changed at the same source revision; use a new version")
                return False
            db.execute("INSERT INTO conversations VALUES(?,?,?,?,?,?)", (
                conversation.id, conversation.source, conversation.title, conversation.language,
                conversation.split, content,
            ))
        return True

    def get(self, identifier: str) -> Conversation:
        with self.connect() as db:
            row = db.execute("SELECT content FROM conversations WHERE id=?", (identifier,)).fetchone()
        if row is None:
            raise KeyError("Conversation not found")
        return Conversation.model_validate_json(row["content"])

    def listing(self, source="", query="", status="all", offset=0, limit=60) -> dict:
        sql = """SELECT c.id,c.title,c.source,c.language,c.split,
                 json_extract(c.content,'$.source_id') AS source_id,
                 json_array_length(json_extract(c.content,'$.turns')) AS turns,
                 count(a.label) AS labeled,
                 sum(CASE WHEN a.label IS NOT NULL AND a.origin='human' THEN 1 ELSE 0 END) AS human,
                 sum(CASE WHEN a.label IS NOT NULL AND a.origin='ai' THEN 1 ELSE 0 END) AS ai
                 FROM conversations c LEFT JOIN annotations a ON a.conversation_id=c.id
                 WHERE (?='' OR c.source=?) AND (?='' OR c.title LIKE ? OR json_extract(c.content,'$.source_id') LIKE ?)
                 GROUP BY c.id"""
        params = (source, source, query, f"%{query}%", f"%{query}%")
        with self.connect() as db:
            rows = [dict(row) for row in db.execute(sql, params)]
        if status == "unlabeled":
            rows = [row for row in rows if row["labeled"] == 0]
        elif status == "ai":
            rows = [row for row in rows if row["ai"] > 0]
        elif status == "human":
            rows = [row for row in rows if row["human"] > 0]
        rows.sort(key=lambda row: (row["source"], row["title"]))
        return {"items": rows[offset:offset + limit], "total": len(rows)}

    def catalog(self):
        with self.connect() as db:
            sources = [dict(row) for row in db.execute(
                "SELECT source,count(*) AS conversations FROM conversations GROUP BY source")]
            counts = dict(db.execute("SELECT origin,count(*) FROM annotations WHERE label IS NOT NULL GROUP BY origin"))
            total = db.execute("SELECT count(*) FROM conversations").fetchone()[0]
        return {"sources": sources, "conversations": total, "human": counts.get("human", 0),
                "ai": counts.get("ai", 0)}

    def annotations(self, identifier: str):
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM annotations WHERE conversation_id=? ORDER BY turn_id,end", (identifier,))]

    def history(self, identifier: str):
        with self.connect() as db:
            return [json.loads(row["payload"]) for row in db.execute(
                "SELECT payload FROM events WHERE conversation_id=? ORDER BY id DESC", (identifier,))]

    def save(self, identifier: str, anchor: Anchor, label: Label | None, *, origin: str,
             actor: str, reason="", model="", prompt_version="") -> dict:
        conversation = self.get(identifier)
        turn, _, _ = position(conversation, anchor)
        if origin not in {"human", "ai"} or not actor.strip():
            raise ValueError("Invalid annotation actor")
        if label not in {None, "non", "fast", "deep"}:
            raise ValueError("Invalid label")
        annotation_id = hashlib.sha256(f"{identifier}:{turn.id}:{anchor.end}".encode()).hexdigest()[:24]
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT * FROM annotations WHERE id=?", (annotation_id,)).fetchone()
            revision = old["revision"] if old else 0
            if revision != anchor.expected_revision:
                raise ConflictError("Nhãn đã thay đổi. Tải lại hội thoại trước khi lưu.")
            if origin == "ai" and old and old["origin"] == "human" and old["label"] is not None:
                raise ConflictError("AI không được ghi đè nhãn đã được người duyệt.")
            current = {
                "id": annotation_id, "conversation_id": identifier, "turn_id": turn.id,
                "start": anchor.start, "end": anchor.end, "revision": revision + 1,
                "label": label, "origin": origin, "actor": actor.strip(), "reason": reason,
                "model": model, "prompt_version": prompt_version,
                "updated_at": datetime.now(UTC).isoformat(),
            }
            db.execute("""INSERT OR REPLACE INTO annotations
                (id,conversation_id,turn_id,start,end,revision,label,origin,actor,reason,model,prompt_version,updated_at)
                VALUES(:id,:conversation_id,:turn_id,:start,:end,:revision,:label,:origin,:actor,:reason,:model,:prompt_version,:updated_at)""", current)
            event = {**current, "action": "remove" if label is None else "label",
                     "previous_label": old["label"] if old else None,
                     "previous_origin": old["origin"] if old else None}
            db.execute("INSERT INTO events(annotation_id,conversation_id,payload) VALUES(?,?,?)",
                       (annotation_id, identifier, json.dumps(event, ensure_ascii=False)))
        return current

    def snapshot(self):
        with self.connect() as db:
            db.execute("BEGIN")
            labels = [dict(row) for row in db.execute("SELECT * FROM annotations ORDER BY id")]
            identifiers = {row["conversation_id"] for row in labels}
            conversations = {row["id"]: json.loads(row["content"]) for row in db.execute(
                "SELECT id,content FROM conversations") if row["id"] in identifiers}
            events = [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM events ORDER BY id")]
        return conversations, labels, events
