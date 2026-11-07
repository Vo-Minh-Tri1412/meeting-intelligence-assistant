"""CP1 only: pure internal normalization, never a publication decision.

Inputs are structural ASRResult/ProjectedASRResult objects (no external imports).
Coordinates must be declared. Numeric timing without explicit provenance is UNKNOWN.
Coverage is established only by exact Python string offsets supplied by the caller;
Unicode normalization, fuzzy matching and joining tokens are deliberately absent.
"""

from dataclasses import dataclass
from enum import Enum
from math import isclose, isfinite
from numbers import Integral, Real
from typing import Sequence


class Coordinates(str, Enum):
    CROP_RELATIVE = "crop_relative_seconds"
    SESSION_ABSOLUTE = "session_absolute_seconds"


class Provenance(str, Enum):
    MODEL = "model"
    ESTIMATED = "estimated"
    UNAVAILABLE = "unavailable"
    UNKNOWN = "unknown"


class Coverage(str, Enum):
    COMPLETE = "complete"
    PARTIAL = "partial"
    NONE = "none"
    UNKNOWN = "unknown"
    INVALID = "invalid"


class Timing(str, Enum):
    TIMED = "timed"
    UNTIMED = "untimed"
    MIXED = "mixed"
    INVALID = "invalid"


@dataclass(frozen=True, slots=True)
class CropBounds:
    start_s: float | None
    end_s: float | None
    sample_rate: int | None = None
    start_sample: int | None = None
    end_sample: int | None = None


@dataclass(frozen=True, slots=True)
class Issue:
    code: str
    word_index: int | None = None
    detail: str = ""


@dataclass(frozen=True, slots=True)
class NormalizedWord:
    text: str | None
    start_s: float | None
    end_s: float | None
    session_start_s: float | None
    session_end_s: float | None
    timing: Timing
    provenance: Provenance
    confidence: float | None
    text_span: tuple[int, int] | None


@dataclass(frozen=True, slots=True)
class NormalizedResult:
    original_text: str | None
    text_present: bool
    source_segment_id: str | int | None
    backend_name: str | None
    coordinates: Coordinates
    crop: CropBounds
    words: tuple[NormalizedWord, ...] | None
    timing: Timing
    coverage: Coverage
    issues: tuple[Issue, ...]

    @property
    def valid(self) -> bool:
        return not self.issues

    @property
    def empty(self) -> bool:
        """Empty result, not an acoustic-silence determination."""
        return self.valid and self.original_text == "" and not self.words


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, Real):
        return None
    number = float(value)
    return number if isfinite(number) else None


def _crop_issues(crop: CropBounds) -> list[Issue]:
    start, end = _number(crop.start_s), _number(crop.end_s)
    if start is None or end is None or start < 0 or end <= start:
        return [Issue("INVALID_CROP", detail=repr(crop))]
    samples = (crop.sample_rate, crop.start_sample, crop.end_sample)
    if any(value is not None for value in samples):
        if any(isinstance(v, bool) or not isinstance(v, Integral) for v in samples):
            return [Issue("INVALID_SAMPLE_BOUNDS", detail=repr(samples))]
        sr, left, right = samples
        if sr <= 0 or left < 0 or right <= left:
            return [Issue("INVALID_SAMPLE_BOUNDS", detail=repr(samples))]
        if not (
            isclose(start, left / sr, rel_tol=0, abs_tol=1e-12)
            and isclose(end, right / sr, rel_tol=0, abs_tol=1e-12)
        ):
            return [Issue("INCONSISTENT_SAMPLE_BOUNDS", detail=repr(samples))]
    return []


def normalize_asr_result(
    result: object,
    *,
    coordinates: Coordinates,
    crop: CropBounds,
    provenance: Sequence[Provenance] | None = None,
    text_spans: Sequence[tuple[int, int] | None] | None = None,
) -> NormalizedResult:
    """Snapshot text/alignment without inference, clamping or upstream mutation.

    ``text_spans`` are optional exact character offsets into original_text, one
    per word, in token order. COMPLETE means every non-whitespace character has
    a timed, exactly matching span; it does not establish acoustic correctness.
    Absence of offsets leaves numeric alignment coverage UNKNOWN, even when
    joining the words would resemble the text. Provenance is caller evidence,
    never inferred from backend_name or mere presence of numerical timestamps.

    Wrong invocation types raise TypeError. Bad result data produces issues and
    an invalid snapshot retaining original text; no publication is authorized.
    """
    if not isinstance(coordinates, Coordinates) or not isinstance(crop, CropBounds):
        raise TypeError("explicit Coordinates and CropBounds are required")
    issues = _crop_issues(crop)
    crop_valid = not issues
    # Detach even invalid context from incorrectly typed mutable caller values.
    bounds = CropBounds(
        _number(crop.start_s), _number(crop.end_s),
        *(int(v) if isinstance(v, Integral) and not isinstance(v, bool) else None
          for v in (crop.sample_rate, crop.start_sample, crop.end_sample)),
    )
    present = hasattr(result, "text")
    raw_text = getattr(result, "text", None)
    text = raw_text if isinstance(raw_text, str) else None
    if text is None:
        issues.append(Issue("MISSING_TEXT" if not present else "INVALID_TEXT", detail=repr(raw_text)))

    # Projected results carry their own absolute crop metadata. Never accept a
    # caller context that silently disagrees with it.
    for attr, expected in (("crop_start_time_s", crop.start_s), ("crop_end_time_s", crop.end_s)):
        if hasattr(result, attr):
            if coordinates is Coordinates.CROP_RELATIVE:
                issues.append(Issue("PROJECTED_COORDINATE_MISMATCH", detail=attr))
                crop_valid = False
            supplied = _number(getattr(result, attr))
            target = _number(expected)
            if supplied is None or target is None or not isclose(supplied, target, rel_tol=0, abs_tol=1e-12):
                issues.append(Issue("CROP_METADATA_MISMATCH", detail=attr))
                crop_valid = False

    raw_words = getattr(result, "words", None)
    if raw_words is not None and not isinstance(raw_words, (list, tuple)):
        issues.append(Issue("INVALID_WORD_LIST", detail=type(raw_words).__name__))
        raw_words = ()
    count = len(raw_words) if raw_words is not None else 0
    if provenance is not None and (len(provenance) != count or any(not isinstance(p, Provenance) for p in provenance)):
        raise TypeError("provenance must contain one Provenance per word")
    if text_spans is not None and len(text_spans) != count:
        raise TypeError("text_spans must contain one optional span per word")

    words: list[NormalizedWord] = []
    previous_span_end = 0
    for i, word in enumerate(raw_words or ()):
        token = getattr(word, "text", None)
        if not isinstance(token, str) or not token:
            issues.append(Issue("INVALID_WORD_TEXT", i, repr(token)))
            token = token if isinstance(token, str) else None
        raw_start, raw_end = getattr(word, "start_s", None), getattr(word, "end_s", None)
        start, end = _number(raw_start), _number(raw_end)
        timing = Timing.UNTIMED
        absolute_start = absolute_end = None
        if raw_start is not None or raw_end is not None:
            timing = Timing.TIMED
            if raw_start is None or raw_end is None:
                issues.append(Issue("PARTIAL_TIMESTAMP_PAIR", i, repr((raw_start, raw_end))))
                timing = Timing.INVALID
            elif start is None or end is None:
                issues.append(Issue("INVALID_TIMESTAMP_NUMBER", i, repr((raw_start, raw_end))))
                timing = Timing.INVALID
            elif start < 0 or end < start:
                issues.append(Issue("INVALID_TIMESTAMP_INTERVAL", i, repr((start, end))))
                timing = Timing.INVALID
            elif crop_valid:
                assert bounds.start_s is not None and bounds.end_s is not None
                offset = bounds.start_s if coordinates is Coordinates.CROP_RELATIVE else 0.0
                absolute_start, absolute_end = start + offset, end + offset
                if absolute_start < bounds.start_s or absolute_end > bounds.end_s:
                    issues.append(Issue("TIMESTAMP_OUTSIDE_CROP", i, repr((start, end))))
                    timing = Timing.INVALID
                    absolute_start = absolute_end = None

        origin = provenance[i] if provenance is not None else (
            Provenance.UNAVAILABLE if timing is Timing.UNTIMED else Provenance.UNKNOWN
        )
        if (timing is Timing.UNTIMED and origin is not Provenance.UNAVAILABLE) or (
            timing is Timing.TIMED and origin is Provenance.UNAVAILABLE
        ):
            issues.append(Issue("PROVENANCE_CONTRADICTION", i, origin.value))
        raw_confidence = getattr(word, "confidence", None)
        confidence = _number(raw_confidence)
        if raw_confidence is not None and (confidence is None or not 0 <= confidence <= 1):
            issues.append(Issue("INVALID_CONFIDENCE", i, repr(raw_confidence)))
            confidence = None

        span = text_spans[i] if text_spans is not None else None
        if span is not None:
            if (
                not isinstance(span, (tuple, list)) or len(span) != 2
                or any(isinstance(v, bool) or not isinstance(v, Integral) for v in span)
                or text is None or not (previous_span_end <= span[0] < span[1] <= len(text))
                or text[span[0]:span[1]] != token
            ):
                issues.append(Issue("INVALID_TEXT_SPAN", i, repr(span)))
                span = None
            else:
                span = (int(span[0]), int(span[1]))
                previous_span_end = span[1]
        words.append(NormalizedWord(
            token, start, end, absolute_start, absolute_end, timing, origin, confidence, span
        ))

    if text == "" and any(w.text for w in words):
        issues.append(Issue("EMPTY_TEXT_WITH_WORD_CONTENT"))
    timed = [w for w in words if w.timing is Timing.TIMED]
    timing = Timing.UNTIMED if not timed else (
        Timing.TIMED if len(timed) == len(words) else Timing.MIXED
    )
    coverage = Coverage.NONE
    if timed:
        coverage = Coverage.UNKNOWN
        if text_spans is not None and text is not None:
            covered = {index for w in timed if w.text_span is not None for index in range(*w.text_span)}
            required = {index for index, char in enumerate(text) if not char.isspace()}
            if covered:
                coverage = Coverage.COMPLETE if required <= covered else Coverage.PARTIAL
    if any(issue.code != "INVALID_CONFIDENCE" for issue in issues):
        coverage = Coverage.INVALID
    if any(w.timing is Timing.INVALID for w in words) or not crop_valid:
        timing = Timing.INVALID
    segment_id = getattr(result, "segment_id", None)
    if isinstance(segment_id, Integral) and not isinstance(segment_id, bool):
        segment_id = int(segment_id)
    elif not isinstance(segment_id, str):
        segment_id = None
    backend = getattr(result, "backend_name", None)
    return NormalizedResult(
        text, present, segment_id, backend if isinstance(backend, str) else None,
        coordinates, bounds, None if raw_words is None else tuple(words),
        timing, coverage, tuple(issues),
    )
