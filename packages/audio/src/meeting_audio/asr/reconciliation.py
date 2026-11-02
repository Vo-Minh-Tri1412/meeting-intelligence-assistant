"""
ASR/reconciliation.py

Transcript Refinement, Promotion & Reconciliation Policy for Phase 7C.4.3.
Provides conservative text normalization, multi-candidate comparison,
append-only revision history, explicit promotion operations, and optimistic
concurrency protection.

Authoritative Engineering Invariants:
    1. S02 Default Authority: S02 offline transcript remains authoritative by default.
       No S06B candidate may overwrite S02 automatically under any condition.
    2. Conservative Normalization: Comparison applies Unicode NFC, case-folding,
       and whitespace collapse while strictly preserving Vietnamese diacritics,
       repeated tokens, numbers, and named entities.
    3. Explicit Promotion Only: S06B promotion requires explicit user/reviewer approval
       via promote_refinement(), accompanied by a verified expected_revision_id and reason.
    4. Optimistic Concurrency: Stale expected_revision_id values reject promotion to prevent
       lost updates or out-of-order revision overwrites.
    5. Append-Only Provenance: Revisions are never overwritten or deleted; historical S01
       and S02 outputs remain permanently inspectable in UtteranceRecord.revisions.
    6. No-Speech & Hallucination Guard: Empty candidates, failed candidates, and candidates
       lacking a valid S02 baseline cannot be promoted.
"""
from __future__ import annotations

import time
import unicodedata
from dataclasses import dataclass
from enum import Enum
from typing import Optional

from meeting_audio.asr.contracts import ASRResult, ProjectedASRResult
from meeting_audio.asr.refinement import RefinementState


class ReconciliationDecision(str, Enum):
    """Evaluation outcome when comparing an S06B refinement candidate against S02."""
    AGREEMENT = "agreement"
    REVIEW_REQUIRED = "review_required"
    REJECTED_EMPTY = "rejected_empty"
    REJECTED_FAILED = "rejected_failed"
    REJECTED_STALE = "rejected_stale"


class PromotionError(Exception):
    """Base exception for transcript promotion failures."""


class UtteranceNotFoundError(PromotionError):
    """Raised when the specified utterance_id does not exist."""


class StaleRevisionError(PromotionError):
    """Raised when expected_revision_id does not match the active effective revision."""


class InvalidCandidateError(PromotionError):
    """Raised when the refinement candidate is missing, incomplete, failed, empty, or mismatched."""


class MissingBaselineError(PromotionError):
    """Raised when the utterance lacks a valid S02 offline transcript baseline."""


def normalize_for_comparison(text: str) -> str:
    """
    Conservative normalization for transcript comparison.

    Transformations:
        1. Unicode NFC normalization (unicodedata.normalize('NFC', text)).
        2. Case normalization (.lower()).
        3. Collapsing consecutive whitespace into a single space and stripping ends.

    Preserves:
        - Vietnamese diacritics (e.g. 'à', 'á', 'ơ', 'ư', 'đ', 'ệ').
        - Spoken numbers vs digits ('hai' vs '2' remain distinct).
        - Repeated words ('rất rất' remains 'rất rất').
        - Meaningful tokens and named entities are not removed or altered.
    """
    if not text:
        return ""
    # 1. Unicode NFC
    nfc_text = unicodedata.normalize("NFC", text)
    # 2. Case normalization
    lower_text = nfc_text.lower()
    # 3. Collapse whitespace and strip
    return " ".join(lower_text.split())


@dataclass(frozen=True, slots=True)
class ReconciliationEvaluation:
    """Detailed evaluation results comparing S06B refinement candidate against S02."""
    decision: ReconciliationDecision
    s02_normalized: str
    s06b_normalized: str
    s01_normalized: Optional[str] = None
    cross_track_agreement_with_s01: bool = False
    details: Optional[str] = None
    evaluated_at_s: float = 0.0


@dataclass(frozen=True, slots=True)
class TranscriptRevision:
    """
    An immutable append-only record in the revision history of an utterance.
    
    Captures complete provenance: source track, raw model output, normalized form,
    order metadata, parent linkage, promotion status, and approval reason.
    """
    revision_id: str
    utterance_id: int
    source_track: str                     # "S01", "S02", or "S06B"
    raw_text: str
    normalized_text: str
    created_at_s: float
    sequence_number: int                  # 1-indexed within utterance
    parent_revision_id: Optional[str] = None
    promotion_status: str = "unpromoted"  # "streaming_preview", "authoritative_default", "promoted"
    is_promoted: bool = False
    approval_reason: Optional[str] = None
    projected_result: Optional[ProjectedASRResult] = None
    raw_result: Optional[ASRResult] = None


@dataclass(frozen=True, slots=True)
class PromotionResult:
    """Outcome of an explicit promote_refinement call."""
    success: bool
    utterance_id: int
    promoted_revision_id: str
    effective_text: str
    previous_revision_id: str
    approval_reason: str
    is_idempotent_repeat: bool = False


def evaluate_refinement_candidate(
    s02_text: Optional[str],
    s06b_text: Optional[str],
    s01_text: Optional[str] = None,
    *,
    refinement_state: RefinementState = RefinementState.COMPLETED,
    error: Optional[str] = None,
    evaluated_at_s: float = 0.0,
) -> ReconciliationEvaluation:
    """
    Evaluate an S06B refinement candidate against the S02 baseline transcript.
    """
    if evaluated_at_s <= 0.0:
        evaluated_at_s = time.time()

    # 1. Check for refinement inference failure or error
    if refinement_state in (RefinementState.FAILED, RefinementState.CANCELLED, RefinementState.DROPPED_QUEUE_FULL) or error:
        return ReconciliationEvaluation(
            decision=ReconciliationDecision.REJECTED_FAILED,
            s02_normalized=normalize_for_comparison(s02_text or ""),
            s06b_normalized="",
            s01_normalized=normalize_for_comparison(s01_text) if s01_text else None,
            cross_track_agreement_with_s01=False,
            details=f"Refinement not successful: state={refinement_state.value}, error={error}",
            evaluated_at_s=evaluated_at_s,
        )

    # 2. Check for empty or whitespace-only S06B output
    if not s06b_text or not s06b_text.strip():
        return ReconciliationEvaluation(
            decision=ReconciliationDecision.REJECTED_EMPTY,
            s02_normalized=normalize_for_comparison(s02_text or ""),
            s06b_normalized="",
            s01_normalized=normalize_for_comparison(s01_text) if s01_text else None,
            cross_track_agreement_with_s01=False,
            details="S06B produced empty or whitespace-only transcript",
            evaluated_at_s=evaluated_at_s,
        )

    # 3. Check for missing or empty S02 baseline transcript
    if not s02_text or not s02_text.strip():
        return ReconciliationEvaluation(
            decision=ReconciliationDecision.REVIEW_REQUIRED,
            s02_normalized="",
            s06b_normalized=normalize_for_comparison(s06b_text),
            s01_normalized=normalize_for_comparison(s01_text) if s01_text else None,
            cross_track_agreement_with_s01=False,
            details="S02 baseline transcript is empty or missing; speech presence unverified",
            evaluated_at_s=evaluated_at_s,
        )

    # 4. Normalize and compare S02 and S06B
    norm_s02 = normalize_for_comparison(s02_text)
    norm_s06b = normalize_for_comparison(s06b_text)
    norm_s01 = normalize_for_comparison(s01_text) if s01_text else None

    # Check cross-track agreement with S01
    cross_agreement = (
        norm_s01 is not None
        and norm_s01 == norm_s06b
        and norm_s01 != norm_s02
    )

    if norm_s02 == norm_s06b:
        return ReconciliationEvaluation(
            decision=ReconciliationDecision.AGREEMENT,
            s02_normalized=norm_s02,
            s06b_normalized=norm_s06b,
            s01_normalized=norm_s01,
            cross_track_agreement_with_s01=False,
            details="S02 and S06B transcripts are equivalent under comparison normalization",
            evaluated_at_s=evaluated_at_s,
        )
    else:
        details_msg = "Meaningful textual difference between S02 and S06B"
        if cross_agreement:
            details_msg += " (cross-track agreement observed: S06B matches S01)"
        return ReconciliationEvaluation(
            decision=ReconciliationDecision.REVIEW_REQUIRED,
            s02_normalized=norm_s02,
            s06b_normalized=norm_s06b,
            s01_normalized=norm_s01,
            cross_track_agreement_with_s01=cross_agreement,
            details=details_msg,
            evaluated_at_s=evaluated_at_s,
        )
