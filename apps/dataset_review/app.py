"""Loopback-only review app. No imports from the production inference pipeline."""

import re
import secrets
import sqlite3
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .catalog import Catalog, DataError, digest, validate_output
from .store import Conflict, Store, export_reviews

STATIC = Path(__file__).parent / "static"


def audio_media_type(path):
    # D1 inventories copied media as .mp3 1/2/3 too; the suffix number is not a codec.
    match = re.search(r"\.(wav|mp3|m4a|flac|ogg)(?: \d+)?$", str(path), re.I)
    return {"wav": "audio/wav", "mp3": "audio/mpeg", "m4a": "audio/mp4",
            "flac": "audio/flac", "ogg": "audio/ogg"}.get(
                match[1].lower() if match else "", "application/octet-stream")


class ReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    set_id: Literal["starter", "full"]
    verdict: Literal["MATCH", "MISMATCH", "UNCERTAIN", "OTHER"]
    custom_response: str = Field(default="", max_length=20000)
    notes: str = Field(default="", max_length=20000)
    selected_reference_key: str | None = None
    context_hash: str
    expected_revision: int = Field(ge=0)


class PositionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    set_id: Literal["starter", "full"]
    token: str


def create_app(audit_dir, roots_config, database):
    catalog = Catalog(audit_dir, roots_config)
    database = validate_output(database, catalog)
    store = Store(database)
    app = FastAPI(title="Đối chiếu dữ liệu local", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.catalog, app.state.store = catalog, store
    csrf = secrets.token_urlsafe(32)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        if request.client and request.client.host not in ("127.0.0.1", "::1", "testclient"):
            return Response("Chỉ chấp nhận kết nối local.", status_code=403)
        origin = request.headers.get("origin")
        expected = f"{request.url.scheme}://{request.url.netloc}"
        if origin and origin != expected:
            return Response("Từ chối yêu cầu khác origin.", status_code=403)
        if request.headers.get("sec-fetch-site") == "cross-site":
            return Response("Từ chối yêu cầu cross-site.", status_code=403)
        if request.method not in ("GET", "HEAD"):
            if not secrets.compare_digest(request.headers.get("x-review-token", ""), csrf):
                return Response("Thiếu token local. Hãy tải lại trang.", status_code=403)
            try:
                if int(request.headers.get("content-length", "0") or 0) > 256000:
                    return Response("Nội dung quá dài.", status_code=413)
            except ValueError:
                return Response("Độ dài nội dung không hợp lệ.", status_code=400)
        response = await call_next(request)
        response.headers.update({"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
            "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"})
        return response

    @app.exception_handler(DataError)
    async def bad_data(request, exc):
        return Response(str(exc), status_code=409, media_type="text/plain")

    @app.get("/")
    def index():
        return Response((STATIC / "index.html").read_bytes(), media_type="text/html")

    @app.get("/app.js")
    def script():
        return Response((STATIC / "app.js").read_bytes(), media_type="text/javascript")

    @app.get("/style.css")
    def styles():
        return Response((STATIC / "style.css").read_bytes(), media_type="text/css")

    @app.get("/api/bootstrap")
    def bootstrap():
        return {"csrf_token": csrf, "sets": {k: len(v) for k, v in catalog.sets.items()},
                "selection": catalog.selection, "schema_version": "D2.1"}

    @app.get("/api/sets/{set_id}")
    def review_set(set_id: str):
        if set_id not in catalog.sets:
            raise HTTPException(404, "Không có bộ mẫu này.")
        tokens = catalog.sets[set_id]
        saved = {r["sample_id"] for r in store.all()}
        resume = store.position(set_id)
        if resume not in tokens:
            resume = next((t for t in tokens if catalog.identity(t) not in saved), tokens[0] if tokens else None)
        return {"tokens": tokens, "resume": resume, "saved_count": sum(catalog.identity(t) in saved for t in tokens)}

    @app.get("/api/items/{token}")
    def item(token: str):
        data = catalog.item(token)
        review = store.get(data["sample_id"])
        data["review"] = review
        data["stale"] = bool(review and review["context_hash"] != data["context_hash"])
        return data

    @app.get("/api/audio/{token}")
    def audio(token: str, request: Request):
        identity = catalog.identity(token)
        row = catalog.records[identity]
        data = catalog.scoped_read(identity)
        if digest(data) != row["sha256"]:
            raise DataError("Audio đã đổi SHA-256 so với D1; không phát file khác.")
        mime = audio_media_type(row["path"])
        headers = {"Accept-Ranges": "bytes"}
        total = len(data)
        if request.headers.get("range"):
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", request.headers["range"])
            try:
                if not match or not any(match.groups()):
                    raise ValueError
                left, right = match.groups()
                start = int(left) if left else max(0, total-int(right))
                end = min(total-1, int(right)) if left and right else total-1
                if not 0 <= start <= end < total:
                    raise ValueError
            except ValueError:
                return Response(status_code=416, headers={"Content-Range": f"bytes */{total}"})
            headers["Content-Range"] = f"bytes {start}-{end}/{total}"
            return Response(data[start:end+1], status_code=206, media_type=mime, headers=headers)
        return Response(data, media_type=mime, headers=headers)

    @app.post("/api/position")
    def position(payload: PositionInput):
        if payload.token not in catalog.sets[payload.set_id]:
            raise HTTPException(422, "Mẫu không thuộc bộ đã chọn.")
        store.position(payload.set_id, payload.token)
        return {"ok": True}

    @app.post("/api/reviews/{token}")
    def save(token: str, payload: ReviewInput):
        if token not in catalog.sets[payload.set_id]:
            raise HTTPException(422, "Mẫu không thuộc bộ đã chọn.")
        current = catalog.item(token)
        if payload.context_hash != current["context_hash"]:
            raise HTTPException(409, "Audio/reference đã đổi từ lúc mở mẫu. Tải lại để xem và xác nhận lại.")
        try:
            return store.save(current, payload.model_dump())
        except Conflict as exc:
            raise HTTPException(409, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(503, "Chưa lưu được vào ổ đĩa. Giữ nội dung đang nhập và thử lại.") from exc

    @app.get("/api/export/{format_name}")
    def export(format_name: str):
        records = store.all()
        for record in records:
            token = digest(record["sample_id"].encode())
            try:
                record["potentially_stale"] = record["context_hash"] != catalog.item(token)["context_hash"]
            except DataError:
                record["potentially_stale"] = True
        try:
            data, mime = export_reviews(records, format_name)
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        return Response(data, media_type=mime,
                        headers={"Content-Disposition": f'attachment; filename="reviews-d2.{format_name}"'})

    return app
