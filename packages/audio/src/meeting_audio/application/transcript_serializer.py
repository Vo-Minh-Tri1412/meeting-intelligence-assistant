"""Serialize reconciliation snapshots into the shared transcript contract.

The FSM keeps internal lifecycle detail (``SegmentState``) that consumers do
not need. This module is the single boundary where Layer 1 output becomes a
``TranscriptSegment`` v0.1.0 record for the live UI (Team 3) and the
intelligence engine (Team 2). See ``docs/contracts/TRANSCRIPT.md``.
"""

from meeting_audio.application.reconciliation_fsm import SegmentSnapshot
from meeting_contracts.models.transcript import TranscriptSegment


def to_transcript_segment(snapshot: SegmentSnapshot) -> TranscriptSegment:
    """Convert one FSM snapshot into a validated contract record.

    Raises ``pydantic.ValidationError`` (a ``ValueError``) if the snapshot
    violates the contract, so malformed data never leaves the module.
    """
    return TranscriptSegment(
        meeting_id=snapshot.meeting_id,
        segment_id=snapshot.segment_id,
        sequence=snapshot.sequence,
        revision=snapshot.revision,
        start_ms=snapshot.start_ms,
        end_ms=snapshot.end_ms,
        speaker_id=snapshot.speaker_id,
        text=snapshot.text,
        is_final=snapshot.is_final,
    )
