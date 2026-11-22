"""SQLite current labels, review queue, and append-only history with strict AI/Human separation."""

import hashlib
import json
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from meeting_intelligence.ml.vi_real_holdout import EXCLUDED_BATCH
from meeting_labeler.models import (
    WINDOW_SOURCE,
    WINDOW_TURN,
    Anchor,
    ConflictError,
    Conversation,
    Label,
    position,
)


def _parse_json_col(raw: str | None, default=None):
    if raw is None or raw == "":
        return default
    return json.loads(raw)


def _decode_annotation_row(row: sqlite3.Row | dict) -> dict:
    item = dict(row)
    item["ai_meta"] = _parse_json_col(item.get("ai_meta"), None)
    item["context_snapshot"] = _parse_json_col(item.get("context_snapshot"), None)
    item["review_reasons"] = _parse_json_col(item.get("review_reasons"), [])
    item["needs_review"] = bool(item.get("needs_review", 0))
    return item


def _immutable_identity(c: Conversation) -> tuple:
    return (
        c.id,
        c.source,
        c.source_id,
        c.source_revision,
        c.title,
        c.language,
        c.split,
        c.group_id,
        c.meeting_date,
        c.derivation_version,
        tuple((t.id, t.speaker, t.text, t.timestamp, t.parent_turn_id) for t in c.turns),
    )


class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL,
                    title TEXT NOT NULL,
                    language TEXT NOT NULL,
                    split TEXT NOT NULL,
                    content TEXT NOT NULL,
                    needs_review INTEGER NOT NULL DEFAULT 0,
                    review_reasons TEXT NOT NULL DEFAULT '[]',
                    priority_score REAL NOT NULL DEFAULT 0.0
                );
                CREATE TABLE IF NOT EXISTS annotations (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id),
                    turn_id TEXT NOT NULL,
                    start INTEGER NOT NULL,
                    end INTEGER NOT NULL,
                    revision INTEGER NOT NULL,
                    label TEXT,
                    origin TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    model TEXT NOT NULL,
                    prompt_version TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    ai_meta TEXT,
                    context_snapshot TEXT,
                    reviewed_from_event_id INTEGER,
                    needs_review INTEGER NOT NULL DEFAULT 0,
                    review_reasons TEXT NOT NULL DEFAULT '[]',
                    UNIQUE(conversation_id, turn_id, end)
                );
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    annotation_id TEXT NOT NULL,
                    conversation_id TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS event_conv ON events(conversation_id,id);
                CREATE INDEX IF NOT EXISTS ann_conv ON annotations(conversation_id);
                CREATE INDEX IF NOT EXISTS conv_source ON conversations(source,title);
            """)
            self._migrate(db)

    @staticmethod
    def _migrate(db: sqlite3.Connection) -> None:
        conv_cols = {r[1] for r in db.execute("PRAGMA table_info(conversations)")}
        if "needs_review" not in conv_cols:
            db.execute("ALTER TABLE conversations ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0")
        if "review_reasons" not in conv_cols:
            db.execute("ALTER TABLE conversations ADD COLUMN review_reasons TEXT NOT NULL DEFAULT '[]'")
        if "priority_score" not in conv_cols:
            db.execute("ALTER TABLE conversations ADD COLUMN priority_score REAL NOT NULL DEFAULT 0.0")

        ann_cols = {r[1] for r in db.execute("PRAGMA table_info(annotations)")}
        if "ai_meta" not in ann_cols:
            db.execute("ALTER TABLE annotations ADD COLUMN ai_meta TEXT")
        if "context_snapshot" not in ann_cols:
            db.execute("ALTER TABLE annotations ADD COLUMN context_snapshot TEXT")
        if "reviewed_from_event_id" not in ann_cols:
            db.execute("ALTER TABLE annotations ADD COLUMN reviewed_from_event_id INTEGER")
        if "needs_review" not in ann_cols:
            db.execute("ALTER TABLE annotations ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0")
        if "review_reasons" not in ann_cols:
            db.execute("ALTER TABLE annotations ADD COLUMN review_reasons TEXT NOT NULL DEFAULT '[]'")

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
        reasons = list(conversation.review_flags)
        if any(t.speaker_status in {"unknown", "diarized_unverified"} for t in conversation.turns):
            if "unverified_speaker" not in reasons:
                reasons.append("unverified_speaker")
        verdict = conversation.curation_meta.get("judge_verdict") or {}
        relevance = float(verdict.get("relevance_score") or 0.0)
        stratum_boost = 0.15 if conversation.curation_stratum == "action_enriched" else 0.0
        priority = round(min(1.0, relevance + stratum_boost), 4)

        with self.connect() as db:
            old = db.execute(
                "SELECT content FROM conversations WHERE id=?", (conversation.id,)
            ).fetchone()
            if old:
                old_conv = Conversation.model_validate_json(old["content"])
                if _immutable_identity(old_conv) != _immutable_identity(conversation):
                    raise ValueError(
                        "Conversation changed at the same source revision; use a new version"
                    )
                if old["content"] != content:
                    ann_review = db.execute(
                        "SELECT 1 FROM annotations WHERE conversation_id=? AND needs_review=1 LIMIT 1",
                        (conversation.id,),
                    ).fetchone()
                    db.execute(
                        "UPDATE conversations SET content=?, needs_review=?, review_reasons=?, priority_score=? WHERE id=?",
                        (
                            content,
                            int(bool(reasons) or ann_review is not None),
                            json.dumps(sorted(set(reasons)), ensure_ascii=False),
                            priority,
                            conversation.id,
                        ),
                    )
                return False
            db.execute(
                "INSERT INTO conversations"
                "(id,source,title,language,split,content,needs_review,review_reasons,priority_score) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    conversation.id,
                    conversation.source,
                    conversation.title,
                    conversation.language,
                    conversation.split,
                    content,
                    int(bool(reasons)),
                    json.dumps(sorted(set(reasons)), ensure_ascii=False),
                    priority,
                ),
            )
        return True

    def get(self, identifier: str) -> Conversation:
        with self.connect() as db:
            row = db.execute(
                """SELECT content FROM conversations WHERE id=? AND
                coalesce(json_extract(content, '$.curation_meta.router_window.batch'), '') != ?""",
                (identifier, EXCLUDED_BATCH),
            ).fetchone()
        if row is None:
            raise KeyError("Conversation not found")
        return Conversation.model_validate_json(row["content"])

    def listing(self, source="", query="", status="all", offset=0, limit=60) -> dict:
        sql = """SELECT c.id, c.title, c.source, c.language, c.split,
                 c.needs_review AS conv_needs_review,
                 c.review_reasons AS conv_review_reasons,
                 c.priority_score AS priority_score,
                 json_extract(c.content, '$.source_id') AS source_id,
                 json_extract(c.content, '$.curation_stratum') AS curation_stratum,
                 json_array_length(json_extract(c.content, '$.turns')) AS turns,
                 count(a.label) AS labeled,
                 sum(CASE WHEN a.label IS NOT NULL AND a.origin='human' THEN 1 ELSE 0 END) AS human,
                 sum(CASE WHEN a.label IS NOT NULL AND a.origin='ai' THEN 1 ELSE 0 END) AS ai,
                 sum(CASE WHEN a.label IS NOT NULL AND a.origin='ai' AND a.needs_review=1
                     THEN 1 ELSE 0 END) AS ai_needs_review
                 FROM conversations c LEFT JOIN annotations a ON a.conversation_id=c.id
                 WHERE (?='' OR c.source=?) AND (?='' OR c.title LIKE ?)
                 AND coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                 GROUP BY c.id"""
        params = (source, source, query, f"%{query}%", EXCLUDED_BATCH)
        with self.connect() as db:
            raw_rows = [dict(row) for row in db.execute(sql, params)]

        rows = []
        for row in raw_rows:
            conv_reasons = _parse_json_col(row.pop("conv_review_reasons", "[]"), [])
            needs_rev = bool(row.pop("conv_needs_review", 0)) or (row["ai_needs_review"] or 0) > 0
            row["needs_review"] = needs_rev
            row["review_reasons"] = conv_reasons
            row["source_id"] = row["source_id"] or row["id"]
            rows.append(row)

        if status == "unlabeled":
            rows = [row for row in rows if row["labeled"] == 0]
        elif status == "ai":
            rows = [row for row in rows if row["ai"] > 0]
        elif status == "human":
            rows = [row for row in rows if row["human"] > 0]
        elif status == "needs_review":
            rows = [row for row in rows if row["needs_review"]]

        if status == "needs_review":
            rows.sort(
                key=lambda r: (
                    -(r["ai_needs_review"] or 0),
                    -len(r["review_reasons"]),
                    -float(r["priority_score"] or 0.0),
                    r["source"],
                    r["title"],
                )
            )
        else:
            rows.sort(
                key=lambda r: (
                    r["source"],
                    -float(r["priority_score"] or 0.0),
                    r["title"],
                )
            )
        return {"items": rows[offset : offset + limit], "total": len(rows)}

    def catalog(self):
        with self.connect() as db:
            sources = [
                dict(row)
                for row in db.execute(
                    """SELECT source,count(*) AS conversations FROM conversations
                    WHERE coalesce(json_extract(content, '$.curation_meta.router_window.batch'), '') != ?
                    GROUP BY source""",
                    (EXCLUDED_BATCH,),
                )
            ]
            counts = dict(
                db.execute(
                    """SELECT a.origin,count(*) FROM annotations a
                    JOIN conversations c ON c.id = a.conversation_id
                    WHERE a.label IS NOT NULL
                    AND coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                    GROUP BY a.origin""",
                    (EXCLUDED_BATCH,),
                )
            )
            needs_review_count = db.execute("""
                SELECT count(*) FROM conversations c
                WHERE coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                AND (c.needs_review=1 OR EXISTS (
                    SELECT 1 FROM annotations a
                    WHERE a.conversation_id=c.id AND a.label IS NOT NULL
                    AND a.origin='ai' AND a.needs_review=1
                ))
            """, (EXCLUDED_BATCH,)).fetchone()[0]
        return {
            "sources": sources,
            "conversations": sum(row["conversations"] for row in sources),
            "human": counts.get("human", 0),
            "ai": counts.get("ai", 0),
            "needs_review": needs_review_count,
        }

    def annotations(self, identifier: str):
        with self.connect() as db:
            return [
                _decode_annotation_row(row)
                for row in db.execute(
                    "SELECT * FROM annotations WHERE conversation_id=? ORDER BY turn_id,end",
                    (identifier,),
                )
            ]

    def history(self, identifier: str):
        with self.connect() as db:
            rows = db.execute(
                "SELECT id, payload FROM events WHERE conversation_id=? ORDER BY id DESC",
                (identifier,),
            ).fetchall()
        return [{**json.loads(row["payload"]), "event_id": row["id"]} for row in rows]

    def review_items(self) -> list[dict]:
        with self.connect() as db:
            rows = db.execute("""
                WITH suggestions AS (
                    SELECT annotation_id, max(id) AS event_id
                    FROM events
                    WHERE json_extract(payload, '$.origin') = 'ai'
                      AND json_extract(payload, '$.label') IS NOT NULL
                    GROUP BY annotation_id
                )
                SELECT a.*, c.content, e.payload AS suggestion
                FROM suggestions s
                JOIN annotations a ON a.id = s.annotation_id
                JOIN conversations c ON c.id = a.conversation_id
                JOIN events e ON e.id = s.event_id
                WHERE a.label IS NOT NULL
                AND coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                ORDER BY c.source, c.title, c.id, a.turn_id, a.end
            """, (EXCLUDED_BATCH,)).fetchall()

        conversations = {}
        items = []
        for row in rows:
            identifier = row["conversation_id"]
            if identifier not in conversations:
                conversation = Conversation.model_validate_json(row["content"])
                turns = {turn.id: (index, turn) for index, turn in enumerate(conversation.turns, 1)}
                conversations[identifier] = conversation, turns
            conversation, turns = conversations[identifier]
            turn_number, turn = turns[row["turn_id"]]
            suggestion = json.loads(row["suggestion"])
            meta = suggestion.get("ai_meta") or {}
            items.append({
                "id": row["id"],
                "conversation_id": identifier,
                "source": conversation.source,
                "source_id": conversation.source_id,
                "title": conversation.title,
                "split": conversation.split,
                "turn_id": turn.id,
                "turn_number": turn_number,
                "speaker": turn.speaker,
                "prefix": turn.text[:row["end"]],
                "start": row["start"],
                "end": row["end"],
                "revision": row["revision"],
                "suggested_label": suggestion["label"],
                "suggested_by": suggestion["actor"],
                "suggestion_reason": suggestion["reason"],
                "uncertainty": meta.get("uncertainty_reason") or "",
                "evidence": meta.get("evidence_refs") or [],
                "label": row["label"],
                "reason": row["reason"],
                "reviewer": row["actor"] if row["origin"] == "human" else "",
            })
            if conversation.source == WINDOW_SOURCE:
                provenance = conversation.curation_meta.get("router_window", {})
                items[-1].update(
                    group_id=conversation.group_id,
                    batch_id=provenance.get("batch", ""),
                    window_data_source=provenance.get("source", ""),
                    window_source_url=provenance.get("source_url", ""),
                    window_source_kind=provenance.get("source_kind", ""),
                    prior_context=turns["prior-context"][1].text if "prior-context" in turns else "",
                    draft_context=turns["draft-context"][1].text if "draft-context" in turns else "",
                )
        return items

    def save(
        self,
        identifier: str,
        anchor: Anchor,
        label: Label | None,
        *,
        origin: str,
        actor: str,
        reason: str = "",
        model: str = "",
        prompt_version: str = "",
        ai_meta: dict | None = None,
        context_snapshot: dict | None = None,
        review_reasons: list[str] | None = None,
    ) -> dict:
        conversation = self.get(identifier)
        turn, _, _ = position(conversation, anchor)
        if conversation.source == WINDOW_SOURCE and (
            turn.id != WINDOW_TURN or anchor.start != 0 or anchor.end != len(turn.text)
        ):
            raise ValueError("Hãy gán nhãn cho toàn bộ cửa sổ Phase 2.")
        if origin not in {"human", "ai"} or not actor.strip():
            raise ValueError("Invalid annotation actor")
        if label not in {None, "non", "fast", "deep"}:
            raise ValueError("Invalid label")
        if origin == "human" and ai_meta is not None:
            raise ValueError("Human labels must never carry AI confidence metadata")

        annotation_id = hashlib.sha256(
            f"{identifier}:{turn.id}:{anchor.end}".encode()
        ).hexdigest()[:24]
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute(
                "SELECT * FROM annotations WHERE id=?", (annotation_id,)
            ).fetchone()
            revision = old["revision"] if old else 0
            if revision != anchor.expected_revision:
                raise ConflictError("Nhãn đã thay đổi. Tải lại hội thoại trước khi lưu.")
            if origin == "ai" and old and old["origin"] == "human" and old["label"] is not None:
                raise ConflictError("AI không được ghi đè nhãn đã được người duyệt.")

            reviewed_from_event_id: int | None = None
            if origin == "human" and old and old["origin"] == "ai":
                ev_row = db.execute(
                    "SELECT id FROM events WHERE annotation_id=? ORDER BY id DESC LIMIT 1",
                    (annotation_id,),
                ).fetchone()
                if ev_row is not None:
                    reviewed_from_event_id = int(ev_row["id"])

            # Strict separation: Human save clears current AI confidence/snapshot/review flags;
            # historical AI event remains untouched in events table.
            stored_ai_meta = ai_meta if origin == "ai" else None
            stored_snapshot = context_snapshot if origin == "ai" else None
            stored_reasons = sorted(set(review_reasons or [])) if origin == "ai" and label else []
            stored_needs_review = int(bool(stored_reasons)) if origin == "ai" and label else 0

            now = datetime.now(UTC).isoformat()
            db_row = {
                "id": annotation_id,
                "conversation_id": identifier,
                "turn_id": turn.id,
                "start": anchor.start,
                "end": anchor.end,
                "revision": revision + 1,
                "label": label,
                "origin": origin,
                "actor": actor.strip(),
                "reason": reason,
                "model": model if origin == "ai" else "",
                "prompt_version": prompt_version if origin == "ai" else "",
                "updated_at": now,
                "ai_meta": json.dumps(stored_ai_meta, ensure_ascii=False)
                if stored_ai_meta is not None
                else None,
                "context_snapshot": json.dumps(stored_snapshot, ensure_ascii=False)
                if stored_snapshot is not None
                else None,
                "reviewed_from_event_id": reviewed_from_event_id,
                "needs_review": stored_needs_review,
                "review_reasons": json.dumps(stored_reasons, ensure_ascii=False),
            }
            db.execute(
                """INSERT OR REPLACE INTO annotations
                (id,conversation_id,turn_id,start,end,revision,label,origin,actor,reason,
                 model,prompt_version,updated_at,ai_meta,context_snapshot,
                 reviewed_from_event_id,needs_review,review_reasons)
                VALUES(:id,:conversation_id,:turn_id,:start,:end,:revision,:label,:origin,:actor,:reason,
                 :model,:prompt_version,:updated_at,:ai_meta,:context_snapshot,
                 :reviewed_from_event_id,:needs_review,:review_reasons)""",
                db_row,
            )
            decoded_current = _decode_annotation_row(db_row)
            event = {
                **decoded_current,
                "action": "remove" if label is None else "label",
                "previous_label": old["label"] if old else None,
                "previous_origin": old["origin"] if old else None,
            }
            cursor = db.execute(
                "INSERT INTO events(annotation_id,conversation_id,payload) VALUES(?,?,?)",
                (annotation_id, identifier, json.dumps(event, ensure_ascii=False)),
            )
            decoded_current["event_id"] = cursor.lastrowid
        return decoded_current

    def snapshot(self):
        with self.connect() as db:
            db.execute("BEGIN")
            labels = [
                _decode_annotation_row(row)
                for row in db.execute("""SELECT a.* FROM annotations a
                    JOIN conversations c ON c.id = a.conversation_id
                    WHERE coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                    ORDER BY a.id""", (EXCLUDED_BATCH,))
            ]
            identifiers = {row["conversation_id"] for row in labels}
            conversations = {
                row["id"]: json.loads(row["content"])
                for row in db.execute("SELECT id,content FROM conversations")
                if row["id"] in identifiers
            }
            events = [
                {**json.loads(row["payload"]), "event_id": row["id"]}
                for row in db.execute("""SELECT e.id, e.payload FROM events e
                    JOIN conversations c ON c.id = e.conversation_id
                    WHERE coalesce(json_extract(c.content, '$.curation_meta.router_window.batch'), '') != ?
                    ORDER BY e.id""", (EXCLUDED_BATCH,))
            ]
        return conversations, labels, events
