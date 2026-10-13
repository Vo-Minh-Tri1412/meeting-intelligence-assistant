"""Boundary behavior needed for a live transcript producer and consumer."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from meeting_contracts.models.transcript import TranscriptSegment

ROOT = Path(__file__).resolve().parents[3]


def fixture() -> dict:
    return json.loads(
        (ROOT / "data/fixtures/transcripts/final_segment.json").read_text(encoding="utf-8")
    )


def test_unicode_content_and_source_offsets_round_trip():
    segment = TranscriptSegment.model_validate(fixture())
    restored = TranscriptSegment.model_validate_json(segment.model_dump_json())
    assert restored == segment
    assert "Quân" in restored.text
    assert restored.start_ms == 12500


def test_partial_unknown_speaker_is_representable_without_invented_identity():
    payload = fixture() | {"is_final": False, "speaker_id": None, "end_ms": None}
    segment = TranscriptSegment.model_validate(payload)
    assert segment.speaker_id is None
    assert segment.is_final is False
    assert segment.end_ms is None


@pytest.mark.parametrize("changes", [
    {"end_ms": 10000},
    {"start_ms": -1},
    {"sequence": 1.5},
    {"revision": 0},
    {"text": "  "},
    {"speaker_id": ""},
    {"schema_version": "future-unknown"},
    {"is_final": True, "calendar_start": "not-a-transcript-field"},
])
def test_invalid_boundary_payload_is_rejected(changes):
    with pytest.raises(ValidationError):
        TranscriptSegment.model_validate(fixture() | changes)
