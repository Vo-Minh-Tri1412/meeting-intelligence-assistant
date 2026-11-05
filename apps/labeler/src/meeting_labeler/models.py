"""Conversation positions and annotation provenance."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Label = Literal["non", "fast", "deep"]
Split = Literal["train", "validation", "test"]


class Turn(BaseModel):
    id: str = Field(min_length=1)
    speaker: str
    text: str = Field(min_length=1)
    timestamp: str = ""


class Conversation(BaseModel):
    id: str
    source: str
    source_id: str
    source_revision: str
    title: str
    language: str
    split: Split
    group_id: str = ""
    meeting_date: str = ""
    turns: list[Turn] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_turns(self) -> "Conversation":
        if len({turn.id for turn in self.turns}) != len(self.turns):
            raise ValueError("Duplicate turn IDs")
        return self


class Anchor(BaseModel):
    model_config = ConfigDict(extra="forbid")
    turn_id: str
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    expected_revision: int = Field(default=0, ge=0)


class HumanLabel(Anchor):
    label: Label
    actor: str = Field(min_length=1, max_length=100)
    reason: str = Field(default="", max_length=4000)


class RemoveLabel(Anchor):
    actor: str = Field(min_length=1, max_length=100)


class AISuggestion(BaseModel):
    label: Label
    reason: str = Field(min_length=1, max_length=4000)


class ConflictError(ValueError):
    pass


def position(conversation: Conversation, anchor: Anchor) -> tuple[Turn, str, str]:
    index = next((i for i, turn in enumerate(conversation.turns) if turn.id == anchor.turn_id), -1)
    if index < 0:
        raise ValueError("Unknown turn")
    turn = conversation.turns[index]
    if not 0 <= anchor.start < anchor.end <= len(turn.text):
        raise ValueError("Invalid selection offsets")
    # Offsets are Unicode code points, not JavaScript UTF-16 code units.
    context = "\n".join(f"{item.speaker}: {item.text}" for item in conversation.turns[:index])
    return turn, context, turn.text[:anchor.end]
