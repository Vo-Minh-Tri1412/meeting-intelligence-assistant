"""Transactional review storage; visiting/playing never creates a verdict."""

import csv
import io
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

from .catalog import reject_links

SCHEMA = "D2.1"
VERDICTS = {"MATCH", "MISMATCH", "UNCERTAIN", "OTHER"}


class Conflict(ValueError):
    pass


class Store:
    def __init__(self, path):
        self.path = path
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS reviews(
                    sample_id TEXT PRIMARY KEY, record TEXT NOT NULL, revision INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS positions(set_id TEXT PRIMARY KEY, token TEXT NOT NULL);
            """)

    @contextmanager
    def connect(self):
        reject_links(self.path.parent)
        if self.path.exists():
            reject_links(self.path)
        db = sqlite3.connect(self.path, timeout=10)
        try:
            db.execute("PRAGMA synchronous=FULL")
            with db:
                yield db
        finally:
            db.close()

    def get(self, sample_id):
        with self.connect() as db:
            row = db.execute("SELECT record FROM reviews WHERE sample_id=?", (sample_id,)).fetchone()
            return json.loads(row[0]) if row else None

    def all(self):
        with self.connect() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT record FROM reviews ORDER BY sample_id")]

    def position(self, set_id, token=None):
        with self.connect() as db:
            if token is not None:
                db.execute("INSERT INTO positions VALUES(?,?) ON CONFLICT(set_id) DO UPDATE SET token=excluded.token", (set_id, token))
            row = db.execute("SELECT token FROM positions WHERE set_id=?", (set_id,)).fetchone()
            return row[0] if row else None

    def save(self, item, payload):
        verdict = payload["verdict"]
        custom = payload["custom_response"]
        if verdict not in VERDICTS or (verdict == "OTHER" and not custom.strip()):
            raise ValueError("Hãy chọn A/B/C/D; lựa chọn D cần nội dung tự nhập.")
        refs = {r["key"]: r for r in item["references"] if r.get("text") is not None}
        selected = payload.get("selected_reference_key")
        if selected is not None and selected not in refs:
            raise ValueError("Reference đã chọn không còn hợp lệ.")
        if verdict == "MATCH" and (selected not in refs or item["audio_error"]):
            raise ValueError("Chưa có audio/reference hợp lệ để xác nhận khớp; hãy dùng C hoặc D.")
        record = {"sample_id": item["sample_id"], "source_audio_sha256": item["audio_sha256"] or item["d1_audio_sha256"],
                  "audio_hash_basis": "OBSERVED_BYTES" if item["audio_sha256"] else "D1_MANIFEST_SOURCE_UNREADABLE",
                  "audio_error": item["audio_error"],
                  "d1_audio_sha256": item["d1_audio_sha256"], "reference_hash": item["reference_hash"],
                  "selected_reference_key": selected,
                  "selected_reference_sha256": refs[selected]["text_sha256"] if selected else None,
                  "context_hash": item["context_hash"], "review_set_id": payload["set_id"],
                  "verdict": verdict, "custom_response": custom, "notes": payload["notes"],
                  "reviewed_at": datetime.now(timezone.utc).isoformat(), "schema_version": SCHEMA,
                  "verification": "REVIEWER_REPORTED_NOT_CERTIFIED_GROUND_TRUTH"}
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            previous = db.execute("SELECT revision FROM reviews WHERE sample_id=?", (item["sample_id"],)).fetchone()
            revision = previous[0] if previous else 0
            if payload["expected_revision"] != revision:
                raise Conflict("Review đã được sửa ở cửa sổ khác. Tải lại mẫu trước khi lưu.")
            record["revision"] = revision + 1
            db.execute("INSERT INTO reviews VALUES(?,?,?) ON CONFLICT(sample_id) DO UPDATE SET record=excluded.record,revision=excluded.revision",
                       (item["sample_id"], json.dumps(record, ensure_ascii=False), revision+1))
            db.execute("INSERT INTO positions VALUES(?,?) ON CONFLICT(set_id) DO UPDATE SET token=excluded.token",
                       (payload["set_id"], item["token"]))
        return record


def export_reviews(records, format_name):
    if format_name == "json":
        return json.dumps(records, ensure_ascii=False, indent=2).encode("utf-8"), "application/json"
    if format_name == "jsonl":
        return ("\n".join(json.dumps(r, ensure_ascii=False) for r in records)+("\n" if records else "")).encode("utf-8"), "application/x-ndjson"
    if format_name != "csv":
        raise ValueError("Định dạng export không hợp lệ.")
    fields = list(records[0]) if records else ["sample_id", "verdict", "custom_response", "notes"]
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=fields)
    writer.writeheader()
    for record in records:
        safe = {}
        for key, value in record.items():
            text = "" if value is None else str(value)
            # Spreadsheet-safe presentation; JSON/JSONL retain the exact raw text.
            if text.lstrip("\ufeff \r\n\t\v\f").startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")):
                text = "'" + text
            safe[key] = text
        writer.writerow(safe)
    return ("\ufeff"+output.getvalue()).encode("utf-8"), "text/csv; charset=utf-8"
