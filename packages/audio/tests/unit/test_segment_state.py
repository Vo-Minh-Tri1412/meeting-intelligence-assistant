"""Unit tests for SegmentState enum."""

from meeting_audio.domain.segment_state import SegmentState


class TestSegmentState:
    """Tests for the SegmentState FSM enum."""

    def test_has_three_states(self) -> None:
        assert len(SegmentState) == 3

    def test_tentative_value(self) -> None:
        assert SegmentState.TENTATIVE == "TENTATIVE"

    def test_interim_value(self) -> None:
        assert SegmentState.INTERIM == "INTERIM"

    def test_finalized_value(self) -> None:
        assert SegmentState.FINALIZED == "FINALIZED"

    def test_string_enum_membership(self) -> None:
        """SegmentState inherits from str, so it should be usable as a string."""
        assert isinstance(SegmentState.TENTATIVE, str)

    def test_lifecycle_ordering(self) -> None:
        """The three states have a defined lifecycle: TENTATIVE -> INTERIM -> FINALIZED."""
        states = [SegmentState.TENTATIVE, SegmentState.INTERIM, SegmentState.FINALIZED]
        assert [s.value for s in states] == ["TENTATIVE", "INTERIM", "FINALIZED"]
