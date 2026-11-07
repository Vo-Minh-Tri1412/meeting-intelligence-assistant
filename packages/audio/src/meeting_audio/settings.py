"""Configurable file-processing budgets, separate from ASR model limits."""

from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from meeting_audio.paths import project_root


class AudioSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=project_root() / ".env", env_prefix="MEETING_AUDIO_", extra="ignore",
    )
    max_upload_bytes: int = Field(default=2 * 1024**3, gt=0)
    max_duration_seconds: float | None = Field(default=None, gt=0)
    read_block_seconds: float = Field(default=10, ge=0.1, le=60)
    max_asr_segment_seconds: float = Field(default=20, ge=1, le=60)
    upload_memory_bytes: int = Field(default=8 * 1024**2, gt=0)
    ffmpeg_dir: Path | None = Field(default=None, exclude=True)

    @field_validator("max_duration_seconds", mode="before")
    @classmethod
    def optional_duration(cls, value):
        return None if value in (None, "", "0", 0) else value
