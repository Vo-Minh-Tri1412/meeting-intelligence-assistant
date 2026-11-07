"""Accepted v0.1 canonical proposal batch and 6-operation draft models."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ProposalOperation = Literal[
    "create_task",
    "update_task",
    "cancel_task",
    "create_event",
    "update_event",
    "cancel_event",
]
ProposalResultType = Literal["proposals", "needs_clarification", "no_change"]
ProposalStatus = Literal["ready", "needs_clarification"]


class SourceRef(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    segment_id: str = Field(min_length=1)
    revision: int = Field(default=1, ge=1, strict=True)
    quote: str | None = None

    @field_validator("segment_id")
    @classmethod
    def reject_blank_segment_id(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("segment_id must not be blank")
        return value.strip()


class ProposalDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposal_id: str = Field(min_length=1)
    operation: ProposalOperation
    target_id: str | None = None
    target_version: int | None = Field(default=None, ge=1)
    supersedes_proposal_id: str | None = None
    title: str = Field(min_length=1)
    description: str | None = None
    owner: str | None = None
    deadline: str | None = None
    task_status: str | None = None
    start: str | None = None
    end: str | None = None
    participants: list[str] = Field(default_factory=list)
    location: str | None = None
    source_refs: list[SourceRef] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)
    status: ProposalStatus = "ready"

    @field_validator("proposal_id", "title")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("proposal_id and title must not be blank")
        return cleaned


class ProposalBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["0.1.0"] = "0.1.0"
    meeting_id: str = Field(min_length=1)
    request_id: str = Field(min_length=1)
    result: ProposalResultType
    summary: str = Field(min_length=1)
    proposals: list[ProposalDraft] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_unique_ids(self) -> Self:
        seen: set[str] = set()
        for item in self.proposals:
            if item.proposal_id in seen:
                raise ValueError(f"Duplicate proposal_id: {item.proposal_id}")
            seen.add(item.proposal_id)
        return self
