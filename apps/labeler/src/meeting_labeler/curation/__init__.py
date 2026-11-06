"""Curation, PII protection, cross-source deduplication, isolated Flash judge, and script gate."""

from meeting_labeler.curation.dedup import CrossSourceDeduplicator
from meeting_labeler.curation.gate import (
    RawConversationInput,
    RawTurnInput,
    curate_candidates,
    stable_split,
    validate_curated_record_gate,
    write_curated_outputs,
)
from meeting_labeler.curation.judge import (
    BudgetExhaustedError,
    GeminiSourceJudge,
    JudgeCache,
    RunBudgetGuard,
    compute_judge_cache_key,
)
from meeting_labeler.curation.schema import (
    ALLOWED_CURATION_MODELS,
    AIJudgeConfig,
    CuratedConversation,
    CuratedTurn,
    CurationConfig,
    QuarantineRecord,
    RedactionSpan,
    RunBudgetConfig,
    SourceJudgeVerdict,
    SourceMapEntry,
)

__all__ = [
    "ALLOWED_CURATION_MODELS",
    "AIJudgeConfig",
    "BudgetExhaustedError",
    "CrossSourceDeduplicator",
    "CurationConfig",
    "CuratedConversation",
    "CuratedTurn",
    "GeminiSourceJudge",
    "JudgeCache",
    "QuarantineRecord",
    "RawConversationInput",
    "RawTurnInput",
    "RedactionSpan",
    "RunBudgetConfig",
    "RunBudgetGuard",
    "SourceJudgeVerdict",
    "SourceMapEntry",
    "compute_judge_cache_key",
    "curate_candidates",
    "stable_split",
    "validate_curated_record_gate",
    "write_curated_outputs",
]
