"""Accepted v0.1 live transcript boundary; stream semantics are defined in shared docs."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class TranscriptSegment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal["0.1.0"] = "0.1.0"
    meeting_id: str = Field(min_length=1)
    segment_id: str = Field(min_length=1)
    sequence: int = Field(ge=0, strict=True)
    revision: int = Field(default=1, ge=1, strict=True)
    start_ms: int = Field(ge=0, strict=True)
    end_ms: int | None = Field(default=None, ge=0, strict=True)
    speaker_id: str | None
    text: str = Field(min_length=1)
    is_final: bool

    @field_validator("meeting_id", "segment_id", "speaker_id", "text")
    @classmethod
    def reject_blank_strings(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("identifiers and content must not be blank")
        return value

    @model_validator(mode="after")
    def validate_interval(self) -> Self:
        if self.end_ms is not None and self.end_ms < self.start_ms:
            raise ValueError("end_ms must not precede start_ms")
        return self
