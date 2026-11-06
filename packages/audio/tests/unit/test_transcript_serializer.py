"""Unit tests for the FSM snapshot → TranscriptSegment v0.1.0 serializer."""

import pytest

from meeting_audio.application.reconciliation_fsm import SegmentSnapshot
from meeting_audio.application.transcript_serializer import to_transcript_segment
from meeting_audio.domain.segment_state import SegmentState
from meeting_contracts.models.transcript import TranscriptSegment


def _snapshot(**overrides: object) -> SegmentSnapshot:
    fields: dict[str, object] = {
        "segment_id": "meeting-demo-seg-42",
        "meeting_id": "meeting-demo",
        "sequence": 42,
        "revision": 3,
        "start_ms": 12500,
        "end_ms": 15300,
        "speaker_id": "speaker-02",
        "text": "Quân phụ trách báo cáo",
        "state": SegmentState.INTERIM,
        "is_final": False,
    }
    fields.update(overrides)
    return SegmentSnapshot(**fields)  # type: ignore[arg-type]


class TestFieldMapping:
    def test_returns_contract_model(self) -> None:
        assert isinstance(to_transcript_segment(_snapshot()), TranscriptSegment)

    def test_copies_identity_and_ordering_fields(self) -> None:
        segment = to_transcript_segment(_snapshot())

        assert segment.meeting_id == "meeting-demo"
        assert segment.segment_id == "meeting-demo-seg-42"
        assert segment.sequence == 42
        assert segment.revision == 3

    def test_copies_timing_speaker_and_text(self) -> None:
        segment = to_transcript_segment(_snapshot())

        assert segment.start_ms == 12500
        assert segment.end_ms == 15300
        assert segment.speaker_id == "speaker-02"
        assert segment.text == "Quân phụ trách báo cáo"

    def test_uses_schema_version_0_1_0(self) -> None:
        assert to_transcript_segment(_snapshot()).schema_version == "0.1.0"

    def test_maps_is_final(self) -> None:
        final = _snapshot(state=SegmentState.FINALIZED, is_final=True)

        assert to_transcript_segment(final).is_final is True
        assert to_transcript_segment(_snapshot()).is_final is False

    def test_unknown_speaker_stays_null(self) -> None:
        assert to_transcript_segment(_snapshot(speaker_id=None)).speaker_id is None


class TestContractShape:
    def test_json_has_exactly_the_contract_fields(self) -> None:
        payload = to_transcript_segment(_snapshot()).model_dump(mode="json")

        assert set(payload) == {
            "schema_version",
            "meeting_id",
            "segment_id",
            "sequence",
            "revision",
            "start_ms",
            "end_ms",
            "speaker_id",
            "text",
            "is_final",
        }

    def test_internal_state_is_not_leaked(self) -> None:
        payload = to_transcript_segment(_snapshot()).model_dump(mode="json")
        assert "state" not in payload

    def test_invalid_snapshot_is_rejected_by_contract(self) -> None:
        with pytest.raises(ValueError):
            to_transcript_segment(_snapshot(start_ms=500, end_ms=100))
