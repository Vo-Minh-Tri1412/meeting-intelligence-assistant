export function acceptTranscript(state, meetingId, envelope) {
  const s = envelope?.segment;
  if (envelope?.type !== "transcript_segment" || !s || s.meeting_id !== meetingId
      || s.schema_version !== "0.1.0" || typeof s.segment_id !== "string" || !s.segment_id
      || !Number.isSafeInteger(s.revision) || s.revision < 1
      || !Number.isSafeInteger(s.sequence) || s.sequence < 0
      || !Number.isSafeInteger(s.start_ms) || s.start_ms < 0
      || (s.end_ms !== null && (!Number.isSafeInteger(s.end_ms) || s.end_ms < s.start_ms))
      || (s.speaker_id !== null && typeof s.speaker_id !== "string")
      || typeof s.text !== "string" || !s.text.trim() || typeof s.is_final !== "boolean") {
    throw Error("Invalid transcript event/meeting");
  }
  const key = `${meetingId}\0${s.segment_id}`, prior = state[key];
  if (prior) {
    if (s.sequence !== prior.sequence) throw Error("Transcript sequence changed");
    if (s.revision < prior.revision) return state;
    if (s.revision === prior.revision) {
      if (Object.keys(s).length !== Object.keys(prior).length
          || Object.keys(s).some((k) => s[k] !== prior[k])) throw Error("Conflicting transcript revision");
      return state;
    }
    if (prior.is_final && !s.is_final) throw Error("Final transcript cannot become provisional");
  }
  return { ...state, [key]: { ...s } };
}
export const transcriptRows = (state, meetingId) => Object.values(state)
  .filter((s) => s.meeting_id === meetingId)
  .sort((a, b) => a.start_ms - b.start_ms || a.sequence - b.sequence || a.segment_id.localeCompare(b.segment_id));
