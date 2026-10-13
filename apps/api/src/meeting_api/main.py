"""Foundation health endpoint. Meeting/product routes are intentionally unimplemented."""

from fastapi import FastAPI

from meeting_api.settings import Settings


def create_app(settings: Settings | None = None) -> FastAPI:
    active_settings = settings if settings is not None else Settings()
    app = FastAPI(title="Meeting Intelligence Assistant", version="0.1.0")

    @app.get("/api/health")
    def health() -> dict[str, str | bool]:
        return {
            "status": "foundation_ready",
            "environment": active_settings.app_env,
            "llm_profiles_configured": active_settings.profiles_configured,
            "inference_implemented": False,
        }

    return app


app = create_app()
