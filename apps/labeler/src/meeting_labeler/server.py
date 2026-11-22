"""Loopback-only local annotation IDE. All model requests require an explicit UI action."""

import argparse
import tomllib
from pathlib import Path
from urllib.parse import urlparse

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings
from meeting_labeler.ai import PROMPT_VERSION, suggest
from meeting_labeler.exporter import export_snapshot, reviewed_windows
from meeting_labeler.importers import import_registry
from meeting_labeler.models import (
    WINDOW_SOURCE,
    Anchor,
    ConflictError,
    HumanLabel,
    RemoveLabel,
    Split,
    audit_anchor_ai_suggestion,
    build_prefix_payload_and_snapshot,
    position,
)
from meeting_labeler.store import Store

ROOT = Path(__file__).resolve().parents[4]


class ExportRequest(BaseModel):
    human_only: bool = True


def _review_thresholds(root: Path) -> tuple[float, float]:
    curation_path = root / "configs/curation.toml"
    if curation_path.exists():
        cfg = tomllib.loads(curation_path.read_text(encoding="utf-8")).get("review_queue", {})
        return (
            float(cfg.get("min_call_confidence", 0.75)),
            float(cfg.get("min_effort_confidence", 0.70)),
        )
    return 0.75, 0.70


def create_app(root: Path = ROOT, database: Path | None = None, ai_suggest=None):
    store = Store(database or root / "runtime/labeler/annotations.sqlite3")
    app = FastAPI(title="Context Annotation Studio", docs_url=None, redoc_url=None)
    app.state.store = store
    suggest_fn = ai_suggest or suggest
    min_call_conf, min_effort_conf = _review_thresholds(root)

    @app.middleware("http")
    async def local_requests(request: Request, call_next):
        origin = request.headers.get("origin")
        host = request.url.hostname
        if origin and (
            urlparse(origin).hostname not in {"127.0.0.1", "localhost"}
            or urlparse(origin).netloc != request.headers.get("host")
        ):
            from starlette.responses import JSONResponse

            return JSONResponse(
                {"detail": "Only same-origin local requests are accepted"}, status_code=403
            )
        if host not in {"localhost", "127.0.0.1", "testserver"}:
            from starlette.responses import JSONResponse

            return JSONResponse({"detail": "Local host required"}, status_code=403)
        return await call_next(request)

    @app.exception_handler(ConflictError)
    async def conflict(request, exc):
        from starlette.responses import JSONResponse

        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.exception_handler(ValueError)
    async def invalid(request, exc):
        from starlette.responses import JSONResponse

        return JSONResponse({"detail": str(exc)}, status_code=400)

    @app.exception_handler(KeyError)
    async def missing(request, exc):
        from starlette.responses import JSONResponse

        return JSONResponse({"detail": "Không tìm thấy hội thoại."}, status_code=404)

    @app.get("/api/catalog")
    def catalog():
        return {
            **store.catalog(),
            "ai_configured": AgentSettings().profile("fast").api_key is not None,
            "context_policy": "prefix-through-anchor-v1",
        }

    @app.post("/api/import")
    def import_data():
        return import_registry(store, root)

    @app.get("/api/conversations")
    def listing(
        source: str = "",
        q: str = "",
        status: str = "all",
        offset: int = Query(0, ge=0),
        limit: int = Query(60, ge=1, le=200),
    ):
        return store.listing(source, q, status, offset, limit)

    @app.get("/api/conversations/{identifier}")
    def detail(identifier: str):
        return {
            "conversation": store.get(identifier).model_dump(),
            "annotations": store.annotations(identifier),
            "history": store.history(identifier),
        }

    @app.get("/api/review")
    def review():
        return {"items": store.review_items()}

    @app.get("/api/review/windows/export")
    def export_reviewed_windows(split: Split = "test", batch: str = ""):
        rows = reviewed_windows(store, root, split, batch)
        return Response(
            "".join(row.model_dump_json() + "\n" for row in rows),
            media_type="application/x-ndjson",
            headers={"Content-Disposition": f'attachment; filename="phase2-{split}-reviewed.jsonl"',
                     "Cache-Control": "no-store"},
        )

    @app.put("/api/conversations/{identifier}/annotations")
    def human(identifier: str, body: HumanLabel):
        return store.save(
            identifier, body, body.label, origin="human", actor=body.actor, reason=body.reason
        )

    @app.delete("/api/conversations/{identifier}/annotations")
    def remove(identifier: str, body: RemoveLabel):
        return store.save(
            identifier, body, None, origin="human", actor=body.actor, reason="Removed by annotator"
        )

    @app.post("/api/conversations/{identifier}/ai")
    def ai_label(identifier: str, body: Anchor):
        conversation = store.get(identifier)
        if conversation.source == WINDOW_SOURCE:
            raise ValueError("Hãy duyệt cửa sổ Phase 2 từ hàng chờ local.")
        position(conversation, body)
        current = next(
            (
                row
                for row in store.annotations(identifier)
                if row["turn_id"] == body.turn_id and row["end"] == body.end
            ),
            None,
        )
        if (current["revision"] if current else 0) != body.expected_revision:
            raise ConflictError("Nhãn đã thay đổi; hãy tải lại trước khi gọi AI.")
        if current and current["origin"] == "human" and current["label"] is not None:
            raise ConflictError("AI không được ghi đè nhãn đã được người duyệt.")
        try:
            result = suggest_fn(conversation, body, AgentSettings())
        except AgentError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from None

        if len(result) == 3:
            suggestion, model, snapshot = result
        else:
            suggestion, model = result
            _, snapshot = build_prefix_payload_and_snapshot(
                conversation, body, model=model, prompt_version=PROMPT_VERSION
            )

        ai_meta, review_reasons = audit_anchor_ai_suggestion(
            conversation,
            body,
            suggestion,
            snapshot,
            min_call_confidence=min_call_conf,
            min_effort_confidence=min_effort_conf,
        )
        return store.save(
            identifier,
            body,
            suggestion.label,
            origin="ai",
            actor=model,
            reason=suggestion.reason,
            model=model,
            prompt_version=snapshot.prompt_version,
            ai_meta=ai_meta,
            context_snapshot=snapshot.model_dump(),
            review_reasons=review_reasons,
        )

    @app.post("/api/export")
    def export(body: ExportRequest):
        return export_snapshot(store, root, body.human_only)

    app.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True), name="studio")
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--import-data", action="store_true", help="Index the registered contextual corpora"
    )
    args = parser.parse_args()
    app = create_app()
    if args.import_data:
        print(import_registry(app.state.store, ROOT), flush=True)
    print(f"Context Studio: http://127.0.0.1:{args.port}", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
