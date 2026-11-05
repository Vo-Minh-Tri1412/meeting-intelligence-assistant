/* Generated from the shared Python contract. Do not edit manually. */

export type SchemaVersion = "0.1.0";
export type MeetingId = string;
export type SegmentId = string;
export type Sequence = number;
export type Revision = number;
export type StartMs = number;
export type EndMs = number | null;
export type SpeakerId = string | null;
export type Text = string;
export type IsFinal = boolean;

export interface TranscriptSegment {
  schema_version?: SchemaVersion;
  meeting_id: MeetingId;
  segment_id: SegmentId;
  sequence: Sequence;
  revision?: Revision;
  start_ms: StartMs;
  end_ms?: EndMs;
  speaker_id: SpeakerId;
  text: Text;
  is_final: IsFinal;
}
