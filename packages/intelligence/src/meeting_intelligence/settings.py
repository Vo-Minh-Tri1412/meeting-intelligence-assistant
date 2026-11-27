"""Local LLM configuration; credentials are never part of status output."""

from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[4]
ProfileName = Literal["fast", "deep"]
ProviderName = Literal["gemini", "deepseek"]


@dataclass(frozen=True)
class ModelProfile:
    name: ProfileName
    model: str
    effort: Literal["none", "low", "high"]
    api_key: SecretStr | None
    provider: ProviderName


class AgentSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    gemini_api_key: SecretStr | None = None
    deepseek_api_key: SecretStr | None = None
    deepseek_timeout_ms: int = Field(default=60000, ge=1000, le=300000)
    deepseek_max_output_tokens: int | None = Field(default=None, ge=1, le=65536)
    deepseek_fast_max_output_tokens: int | None = Field(default=None, ge=1, le=65536)
    deepseek_deep_max_output_tokens: int | None = Field(default=None, ge=1, le=65536)
    gemini_timeout_ms: int = Field(default=60000, ge=1000, le=300000)
    gemini_max_output_tokens: int = Field(default=4096, ge=1, le=65536)
    gemini_max_history_chars: int = Field(default=60000, ge=1000)
    meeting_timezone: str = "Asia/Ho_Chi_Minh"
    fast_llm_provider: ProviderName = "gemini"
    fast_llm_model: str = Field(default="gemini-3.5-flash-lite", min_length=1)
    fast_llm_effort: Literal["none", "low"] = "low"
    fast_llm_api_key: SecretStr | None = None
    deep_llm_provider: ProviderName = "gemini"
    deep_llm_model: str = Field(default="gemini-3.5-flash", min_length=1)
    deep_llm_effort: Literal["high"] = "high"
    deep_llm_api_key: SecretStr | None = None

    @field_validator(
        "gemini_api_key", "deepseek_api_key", "fast_llm_api_key", "deep_llm_api_key", mode="before"
    )
    @classmethod
    def normalize_key(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("fast_llm_model", "deep_llm_model", mode="before")
    @classmethod
    def normalize_model(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("meeting_timezone")
    @classmethod
    def validate_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("MEETING_TIMEZONE must be a valid IANA timezone") from exc
        return value

    @model_validator(mode="after")
    def validate_profiles(self) -> "AgentSettings":
        if self.fast_llm_provider == "gemini" and self.fast_llm_effort == "none":
            raise ValueError("Gemini fast profile requires effort low")
        if (
            self.fast_llm_provider == self.deep_llm_provider == "gemini"
            and self.fast_llm_model == self.deep_llm_model
        ):
            raise ValueError("Gemini fast and deep models must be distinct")
        return self

    def deepseek_output_token_limit(self, profile: ProfileName) -> int:
        if profile == "deep":
            return self.deepseek_deep_max_output_tokens or self.deepseek_max_output_tokens or 8192
        return self.deepseek_fast_max_output_tokens or self.deepseek_max_output_tokens or 4096

    def profile(self, name: ProfileName) -> ModelProfile:
        if name == "fast":
            provider, model, effort, key = (
                self.fast_llm_provider, self.fast_llm_model,
                self.fast_llm_effort, self.fast_llm_api_key,
            )
        else:
            provider, model, effort, key = (
                self.deep_llm_provider, self.deep_llm_model,
                self.deep_llm_effort, self.deep_llm_api_key,
            )
        shared_key = self.deepseek_api_key if provider == "deepseek" else self.gemini_api_key
        return ModelProfile(name, model, effort, key or shared_key, provider)
