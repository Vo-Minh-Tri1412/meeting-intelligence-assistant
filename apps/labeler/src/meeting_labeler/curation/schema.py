"""Schemas and configuration guards for source curation, PII mapping, and script gating."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ALLOWED_CURATION_MODELS = frozenset({"gemini-3.8-flash", "gemini-3.5-flash-lite"})

SpeakerStatus = Literal["verified_source", "thread_author", "diarized_unverified", "unknown"]
CurationStratum = Literal[
    "action_enriched",
    "general_dialogue",
    "judge_independent_eval",
    "needs_human_review",
    "unfiltered_local",
]
JudgeDecision = Literal["accept_action_rich", "accept_general", "needs_review", "reject"]
Split = Literal["train", "validation", "test"]


class SourceJudgeVerdict(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: JudgeDecision
    relevance_score: float = Field(ge=0.0, le=1.0)
    judge_confidence: float = Field(ge=0.0, le=1.0)
    decision_reason: str = Field(min_length=1, max_length=2000)
    detected_signals: list[str] = Field(default_factory=list)
    contradiction_flags: list[str] = Field(default_factory=list)


class RedactionSpan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["email", "phone", "secret", "ip_or_private_url", "handle", "national_id"]
    raw_start: int = Field(ge=0)
    raw_end: int = Field(gt=0)
    replacement: str = Field(min_length=1)

    @model_validator(mode="after")
    def valid_bounds(self) -> "RedactionSpan":
        if self.raw_end <= self.raw_start:
            raise ValueError("Invalid redaction span bounds")
        return self


class SourceMapEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    conversation_id: str = Field(min_length=1)
    turn_id: str = Field(min_length=1)
    source: str = Field(min_length=1)
    raw_relpath: str = Field(min_length=1)
    raw_record_key: str = Field(min_length=1)
    raw_turn_index: int = Field(ge=0)
    raw_sha256: str = Field(min_length=64, max_length=64)
    derived_sha256: str = Field(min_length=64, max_length=64)
    normalizer_version: str = Field(min_length=1)
    transforms_applied: list[str]
    redaction_spans: list[RedactionSpan] = Field(default_factory=list)


class CuratedTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1)
    speaker: str = Field(min_length=1)
    speaker_status: SpeakerStatus = "verified_source"
    text: str = Field(min_length=1)
    timestamp: str = ""
    parent_turn_id: str | None = None


class CuratedConversation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    id: str = Field(min_length=1)
    source: str = Field(min_length=1)
    source_id: str = Field(min_length=1)
    source_revision: str = Field(min_length=1)
    derivation_version: str = Field(min_length=1)
    group_id: str = Field(min_length=1)
    canonical_family_id: str = Field(min_length=1)
    title: str = Field(min_length=1)
    language: str = Field(min_length=1)
    split: Split
    meeting_date: str = ""
    curation_stratum: CurationStratum = "unfiltered_local"
    judge_verdict: SourceJudgeVerdict | None = None
    judge_model: str = ""
    judge_prompt_version: str = ""
    review_flags: list[str] = Field(default_factory=list)
    turns: list[CuratedTurn] = Field(min_length=2)

    @model_validator(mode="after")
    def unique_and_ordered_turns(self) -> "CuratedConversation":
        seen: set[str] = set()
        for turn in self.turns:
            if turn.id in seen:
                raise ValueError(f"Duplicate turn ID in curated conversation: {turn.id}")
            if turn.parent_turn_id is not None and turn.parent_turn_id not in seen:
                raise ValueError(f"Missing prior parent_turn_id {turn.parent_turn_id} at {turn.id}")
            seen.add(turn.id)
        return self


class QuarantineRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    source: str = Field(min_length=1)
    source_id: str = Field(min_length=1)
    raw_relpath: str = Field(min_length=1)
    stage: Literal["pre_clean", "pii_preflight", "ai_judge", "script_gate", "dedup"]
    reason_codes: list[str] = Field(min_length=1)
    detail: str = Field(min_length=1)
    duplicate_of: str | None = None
    judge_verdict: SourceJudgeVerdict | None = None
    preview_title: str = ""
    turn_count: int = Field(default=0, ge=0)


class AIJudgeConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allowed_models: list[str] = Field(
        default_factory=lambda: ["gemini-3.8-flash", "gemini-3.5-flash-lite"]
    )
    model: str = "gemini-3.8-flash"
    thinking_level: Literal["LOW"] = "LOW"
    prompt_version: str = "source-curation-judge-v1"
    min_relevance_score: float = Field(default=0.55, ge=0.0, le=1.0)
    min_judge_confidence: float = Field(default=0.70, ge=0.0, le=1.0)
    general_dialogue_ratio: float = Field(default=0.20, ge=0.0, le=1.0)
    eval_judge_independent_ratio: float = Field(default=0.35, ge=0.0, le=1.0)

    @field_validator("allowed_models")
    @classmethod
    def check_allowlist_subset(cls, value: list[str]) -> list[str]:
        cleaned = [item.strip() for item in value if item.strip()]
        if not cleaned:
            raise ValueError("allowed_models cannot be empty")
        disallowed = set(cleaned) - ALLOWED_CURATION_MODELS
        if disallowed:
            raise ValueError(f"Models outside hard curation allowlist: {sorted(disallowed)}")
        return cleaned

    @model_validator(mode="after")
    def check_selected_model(self) -> "AIJudgeConfig":
        model = self.model.strip()
        if model not in ALLOWED_CURATION_MODELS or model not in self.allowed_models:
            raise ValueError(
                f"Curation model '{self.model}' is forbidden; allowed: {sorted(self.allowed_models)}"
            )
        self.model = model
        return self


class RunBudgetConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_input_chars_per_request: int = Field(default=32000, ge=1000, le=200000)
    max_output_tokens: int = Field(default=1536, ge=128, le=4096)
    max_retries: int = Field(default=1, ge=0, le=3)
    max_consecutive_api_errors: int = Field(default=3, ge=1, le=50)
    max_requests_per_run: int = Field(default=60, ge=1, le=10000)
    max_total_input_tokens_per_run: int = Field(default=200000, ge=1000)
    max_total_output_tokens_per_run: int = Field(default=40000, ge=256)


class GateConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    min_turns: int = Field(default=2, ge=2)
    max_code_ratio: float = Field(default=0.45, ge=0.0, le=1.0)
    near_dup_jaccard_threshold: float = Field(default=0.80, ge=0.5, le=1.0)
    shingle_size: int = Field(default=5, ge=3, le=10)


class ReviewQueueConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    min_call_confidence: float = Field(default=0.75, ge=0.0, le=1.0)
    min_effort_confidence: float = Field(default=0.70, ge=0.0, le=1.0)
    min_judge_confidence: float = Field(default=0.70, ge=0.0, le=1.0)


class CurationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1.0"] = "1.0"
    derivation_version: str = Field(default="curated-v1", min_length=1)
    output_root: str = Field(default="data/processed/intelligence/curated_v1", min_length=1)
    ai_judge: AIJudgeConfig = Field(default_factory=AIJudgeConfig)
    budget: RunBudgetConfig = Field(default_factory=RunBudgetConfig)
    gate: GateConfig = Field(default_factory=GateConfig)
    review_queue: ReviewQueueConfig = Field(default_factory=ReviewQueueConfig)
    outbound_ai_policy: dict[str, bool] = Field(default_factory=dict)
