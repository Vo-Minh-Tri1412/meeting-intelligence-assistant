"""Opt-in final-transcript storage. SQLite commit and derived TXT are separate ACKs."""

import asyncio
import hashlib
import json
import os
import sqlite3
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from meeting_contracts.models.transcript import TranscriptSegment


class TranscriptSecretary:
    """One service owner per database; short connections/transactions, no model work.

    Final rows survive newer provisional events. A revision ledger retains the
    latest event (including provisional) to reject stale/conflicting replay.
    TXT is refreshed explicitly/on close, never on every partial update.
    """

    def __init__(self, database, export_directory):
        self.database = Path(database)
        self.export_directory = Path(export_directory)
        self.database.parent.mkdir(parents=True, exist_ok=True)
        self.export_directory.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS events (meeting TEXT, segment TEXT, revision INTEGER, "
                "payload TEXT NOT NULL, PRIMARY KEY(meeting,segment))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS finals (meeting TEXT, segment TEXT, sequence INTEGER, "
                "revision INTEGER, start_ms INTEGER, end_ms INTEGER, speaker_id TEXT, text TEXT, "
                "is_final INTEGER NOT NULL CHECK(is_final=1), payload TEXT NOT NULL, "
                "PRIMARY KEY(meeting,segment))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS meetings (meeting TEXT PRIMARY KEY, generation INTEGER "
                "NOT NULL DEFAULT 0, exported_generation INTEGER NOT NULL DEFAULT -1)"
            )

    @contextmanager
    def _connect(self):
        db = sqlite3.connect(self.database, timeout=5)
        try:
            db.execute("PRAGMA synchronous=FULL")
            with db:
                yield db
        finally:
            db.close()

    def accept(self, segment):
        segment = TranscriptSegment.model_validate(segment)
        payload = json.dumps(segment.model_dump(mode="json"), ensure_ascii=False, sort_keys=True)
        key = (segment.meeting_id, segment.segment_id)
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute(
                "SELECT revision,payload FROM events WHERE meeting=? AND segment=?", key
            ).fetchone()
            if old:
                if segment.revision < old[0]:
                    return "stale"
                if segment.revision == old[0]:
                    if payload != old[1]:
                        raise ValueError("conflicting payload for same segment revision")
                    return "duplicate"
                previous = json.loads(old[1])
                if previous["sequence"] != segment.sequence:
                    raise ValueError("segment sequence changed across revisions")
                if previous["is_final"] and not segment.is_final:
                    raise ValueError("provisional cannot replace a finalized revision")
            db.execute(
                "INSERT INTO events VALUES(?,?,?,?) ON CONFLICT(meeting,segment) DO UPDATE SET "
                "revision=excluded.revision,payload=excluded.payload",
                (*key, segment.revision, payload),
            )
            if segment.is_final:
                db.execute(
                    "INSERT INTO finals VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(meeting,segment) "
                    "DO UPDATE SET sequence=excluded.sequence,revision=excluded.revision,"
                    "start_ms=excluded.start_ms,end_ms=excluded.end_ms,speaker_id=excluded.speaker_id,"
                    "text=excluded.text,is_final=excluded.is_final,payload=excluded.payload",
                    (
                        *key,
                        segment.sequence,
                        segment.revision,
                        segment.start_ms,
                        segment.end_ms,
                        segment.speaker_id,
                        segment.text,
                        1,
                        payload,
                    ),
                )
                db.execute(
                    "INSERT INTO meetings(meeting,generation) VALUES(?,1) ON CONFLICT(meeting) "
                    "DO UPDATE SET generation=generation+1",
                    (segment.meeting_id,),
                )
        return "committed_final" if segment.is_final else "committed_provisional_ledger"

    @staticmethod
    def _time(ms):
        if ms is None:
            return "?"
        seconds, millis = divmod(ms, 1000)
        minutes, seconds = divmod(seconds, 60)
        hours, minutes = divmod(minutes, 60)
        return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"

    def export(self, meeting_id):
        # BEGIN IMMEDIATE serializes exports with writers so an older snapshot
        # cannot replace a newer TXT. No ASR operation runs inside this lock.
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            state = db.execute(
                "SELECT generation FROM meetings WHERE meeting=?", (meeting_id,)
            ).fetchone()
            generation = state[0] if state else 0
            rows = db.execute(
                "SELECT payload FROM finals WHERE meeting=? ORDER BY sequence,start_ms,segment",
                (meeting_id,),
            ).fetchall()
            lines = ["MEETING TRANSCRIPT", "Meeting ID: " + meeting_id, ""]
            for row in rows:
                s = TranscriptSegment.model_validate_json(row[0])
                speaker = "" if s.speaker_id is None else f" [speaker-id: {s.speaker_id}]"
                lines.extend(
                    [f"[{self._time(s.start_ms)} - {self._time(s.end_ms)}]{speaker} {s.text}", ""]
                )
            data = "\n".join(lines).encode("utf-8")
            target = self.export_directory / (
                hashlib.sha256(meeting_id.encode()).hexdigest() + ".txt"
            )
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(dir=self.export_directory, delete=False) as handle:
                    temporary = Path(handle.name)
                    handle.write(data)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(temporary, target)
                if target.read_bytes() != data:
                    raise OSError("TXT verification failed")
                db.execute(
                    "UPDATE meetings SET exported_generation=? WHERE meeting=?",
                    (generation, meeting_id),
                )
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
        return target

    def close(self):
        with self._connect() as db:
            dirty = [
                r[0]
                for r in db.execute(
                    "SELECT meeting FROM meetings WHERE generation<>exported_generation"
                )
            ]
        return [self.export(meeting) for meeting in dirty]


class SecretarySink:
    """Use as CoordinatorBinding sink. Async lock bounds owned work to one event.

    DB runs off the event loop/model thread. Upstream must await each call, as
    the binding already does. Persistence failure propagates; retry is idempotent.
    UI failure after commit can replay safely; no network exactly-once claim.
    """

    def __init__(self, secretary, downstream=None):
        self.secretary, self.downstream = secretary, downstream
        self._lock = asyncio.Lock()
        self.last_operation = None
        self.last_latency_seconds = None

    async def __call__(self, segment):
        async with self._lock:
            started = time.perf_counter()
            self.last_operation = await self._offload(self.secretary.accept, segment)
            self.last_latency_seconds = time.perf_counter() - started
            if self.downstream is not None:
                await self.downstream(segment)

    async def close(self):
        async with self._lock:
            return await self._offload(self.secretary.close)

    @staticmethod
    async def _offload(function, *args):
        task = asyncio.create_task(asyncio.to_thread(function, *args))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # sqlite threads cannot be canceled. Finish before releasing ownership,
            # so shutdown cannot export before a still-running commit completes.
            try:
                await task
            finally:
                raise
