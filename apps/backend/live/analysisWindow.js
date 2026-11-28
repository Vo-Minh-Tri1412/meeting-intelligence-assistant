const MAX_BATCH_CHARS = 24000;
const MAX_CONTEXT_CHARS = 2000;
const MAX_CONTEXT_SEGMENTS = 4;
const CONTEXT_LOOKBACK_MS = 30000;

export function takeAnalysisBatch(pending) {
  const selected = new Map();
  let chars = 0;
  for (const [id, segment] of pending) {
    // Leave room for fields added by the transcript worker, such as utterance_at.
    const size = JSON.stringify(segment).length + 150;
    if (selected.size && chars + size > MAX_BATCH_CHARS) break;
    selected.set(id, segment);
    chars += size;
  }
  return selected;
}

function precedesBatch(segment, firstTime, firstSourceByTrack) {
  if (Number.isFinite(segment.end_ms)) {
    return segment.end_ms <= firstTime && segment.end_ms >= firstTime - CONTEXT_LOOKBACK_MS;
  }
  const first = firstSourceByTrack.get(segment.track_id);
  return Number.isFinite(segment.source_sample_end) && segment.source_sample_end <= first;
}

export function precedingContext(history, batch, pendingIds) {
  let firstTime = Infinity;
  const firstSourceByTrack = new Map();
  for (const segment of batch.values()) {
    if (Number.isFinite(segment.start_ms)) firstTime = Math.min(firstTime, segment.start_ms);
    else if (segment.track_id && Number.isFinite(segment.source_sample_start)) {
      const first = firstSourceByTrack.get(segment.track_id) ?? Infinity;
      firstSourceByTrack.set(segment.track_id, Math.min(first, segment.source_sample_start));
    }
  }

  const context = [];
  let chars = 0;
  for (const segment of [...history].reverse()) {
    if (!segment.is_final || pendingIds.has(segment.segment_id) ||
        !precedesBatch(segment, firstTime, firstSourceByTrack)) continue;
    const excerpt = {
      text: segment.text, speaker_id: segment.speaker_id ?? null,
      ...(segment.track_id && { track_id: segment.track_id }),
    };
    const size = JSON.stringify(excerpt).length;
    if (chars + size > MAX_CONTEXT_CHARS) continue;
    context.push(excerpt);
    chars += size;
    if (context.length === MAX_CONTEXT_SEGMENTS) break;
  }
  return context.reverse();
}

export function multitrackEvidence(snapshot, batch) {
  const segments = (snapshot.segments || []).filter(segment => batch.has(segment.segment_id));
  const unmapped_segments = (snapshot.unmapped_segments || [])
    .filter(segment => batch.has(segment.segment_id))
    .map((segment) => {
      const clock = snapshot.trackClocks?.[segment.track_id];
      const openedAt = Date.parse(clock?.openedAt);
      if (!Number.isFinite(openedAt) || !(clock.rate > 0)
        || !Number.isFinite(segment.source_sample_start)) return segment;
      return { ...segment, estimated_utterance_at: new Date(openedAt + segment.source_sample_start * 1000 / clock.rate).toISOString() };
    });
  const tracks = new Set();
  const turns = new Set();
  for (const segment of batch.values()) {
    if (segment.track_id) tracks.add(segment.track_id);
    if (segment.turn_id) turns.add(segment.turn_id);
  }
  const coverage = (snapshot.coverage || []).filter(row => tracks.has(row.track_id) || turns.has(row.turn_id));
  return { segments, unmapped_segments, coverage };
}
