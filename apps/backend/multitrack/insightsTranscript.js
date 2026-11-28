import { project } from "./timeline.js";

export function readInsightsTranscript(state, journal) {
  const outputLanguage = state.outputLanguage ?? "vi";
  const missingCapture = Boolean(state.turns?.some((turn) => turn.capture_start_failed));
  if (!journal) return { segments: [], partial: missingCapture, approximateTime: false, firstSpeechAt: null, coveredThroughMs: 0, outputLanguage };
  const origin = Date.parse(state.created_at);
  const tracks = new Map(state.tracks.map((track) => [track.track_id, track]));
  const segments = [];
  let approximateTime = false;
  for (const { row: json } of journal.db.prepare("SELECT row FROM latest_events WHERE status='FINAL' ORDER BY id").iterate()) {
    const row = JSON.parse(json);
    const track = tracks.get(row.track_id);
    if (!track || row.disposition === "RETRACTED" || !row.text?.trim()) continue;
    const clock = project(state, track, row.source_sample_start, row.source_sample_end);
    const trackStart = Math.max(0, Date.parse(track.created_at) - origin) || 0;
    const start = clock.start_ms ?? (trackStart + row.source_sample_start * 1000 / track.sample_rate);
    const end = clock.end_ms ?? (trackStart + row.source_sample_end * 1000 / track.sample_rate);
    approximateTime ||= clock.clock_status !== "VALIDATED_RELATIVE";
    segments.push({
      id: row.segment_id, revision: row.revision, text: row.text,
      start_ms: Math.max(0, Math.round(start)), end_ms: Math.max(0, Math.round(end)),
      ...(Number.isFinite(origin + start) && { utterance_at: new Date(origin + start).toISOString() }),
      track_owner_participant_id: track.participant_id,
      speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY",
      clock_status: clock.clock_status,
    });
  }
  segments.sort((a, b) => a.start_ms - b.start_ms || a.id.localeCompare(b.id));
  const partial = missingCapture || state.tracks.some((track) => track.failure || track.capture_error
    || /BLOCKED|INCOMPLETE/.test(journal.mark(track.track_id)?.status || ""));
  return {
    segments, partial, approximateTime, outputLanguage,
    firstSpeechAt: segments.length ? origin + segments[0].start_ms : null,
    coveredThroughMs: segments.reduce((last, segment) => Math.max(last, segment.end_ms), 0),
  };
}

export function projectFinalInsightsTranscript(state, transcript) {
  if (transcript.meeting_id !== state.meeting_id || !Array.isArray(transcript.segments)
      || !Array.isArray(transcript.unsynchronized_segments)) {
    throw new Error("Invalid final transcript");
  }
  const segments = [...transcript.segments, ...transcript.unsynchronized_segments]
    .filter((row) => typeof row.text === "string" && row.text.trim())
    .map((row) => ({
      id: `final:${row.segment_id ?? `${row.track_id}:${row.source_segment_id}`}`,
      text: row.text.trim(),
      track_id: row.track_id,
      start_ms: row.start_ms ?? null,
      end_ms: row.end_ms ?? null,
      clock_status: row.clock_status,
    }));
  return {
    segments,
    partial: state.job.status === "ASR_BATCH_BLOCKED" || Boolean(transcript.individual_processing_issues?.length)
      || Boolean(state.turns?.some((turn) => turn.capture_start_failed)),
    agenda: state.agenda || [],
    outputLanguage: state.outputLanguage ?? "vi",
  };
}
