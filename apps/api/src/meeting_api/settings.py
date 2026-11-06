"""Environment configuration only. No provider client or inference is initialized."""

from pathlib import Path
from typing import Literal

from pydantic import SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[4]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT / ".env", env_file_encoding="utf-8", extra="ignore"
    )

    app_env: str = "development"
    completed_audio_enabled: bool = False
    meeting_timezone: str = "Asia/Ho_Chi_Minh"
    fast_llm_provider: str = "unconfigured"
    fast_llm_model: str | None = None
    fast_llm_effort: Literal["low"] = "low"
    fast_llm_api_key: SecretStr | None = None
    deep_llm_provider: str = "unconfigured"
    deep_llm_model: str | None = None
    deep_llm_effort: Literal["high"] = "high"
    deep_llm_api_key: SecretStr | None = None

    @field_validator("fast_llm_model", "deep_llm_model", mode="before")
    @classmethod
    def normalize_model_id(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    @model_validator(mode="after")
    def require_distinct_models(self) -> "Settings":
        if (
            self.fast_llm_model
            and self.deep_llm_model
            and self.fast_llm_provider == self.deep_llm_provider
            and self.fast_llm_model == self.deep_llm_model
        ):
            raise ValueError("Fast and deep profiles must select distinct models")
        return self

    @property
    def profiles_configured(self) -> bool:
        return bool(
            self.fast_llm_model
            and self.deep_llm_model
            and self.fast_llm_provider != "unconfigured"
            and self.deep_llm_provider != "unconfigured"
        )
