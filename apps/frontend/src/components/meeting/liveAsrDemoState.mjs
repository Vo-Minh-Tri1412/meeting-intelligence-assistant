// Pure state and presentation logic for Mini Phase 3 Live ASR Demo.

export function applyLiveStreamingEvents(existingMap, response, prevHead = 0, prevMinId = null) {
  const nextMap = new Map(existingMap);
  let minId = prevMinId;
  for (const seg of response?.segments || []) {
    const key = `${seg.track_id}::${seg.segment_id}`;
    const prev = nextMap.get(key);
    if (!prev || seg.revision >= prev.revision) {
      nextMap.set(key, {
        ...seg,
        display_state: seg.disposition === 'RETRACTED'
          ? 'RETRACTED'
          : seg.status === 'FINAL'
            ? 'FINAL'
            : 'FINAL_PENDING',
      });
    }
    if (seg.event_id != null && (minId == null || seg.event_id < minId)) {
      minId = seg.event_id;
    }
  }
  const head = Math.max(prevHead, response?.head_event_id || 0);
  const ordered = [...nextMap.values()].sort((a, b) => (b.event_id || 0) - (a.event_id || 0));
  return {
    map: nextMap,
    head,
    minId,
    ordered,
    activeSegments: ordered.filter(r => r.disposition !== 'RETRACTED'),
    totalSegments: response?.total_segments ?? ordered.length,
    hasMore: Boolean(response?.has_more),
  };
}

export function computeTrackCursorProgress(track, progressRow) {
  const persistedSamples = track?.persisted_samples ?? track?.sample_count ?? 0;
  const savedSourceEnd = track?.saved_source_end ?? persistedSamples;
  const processedCursor = progressRow?.processed ?? 0;
  const finalizedWatermark = progressRow?.finalized ?? 0;
  const gaps = track?.gaps || [];
  const includesGap = savedSourceEnd > persistedSamples || gaps.length > 0;
  const backlogSamples = Math.max(0, savedSourceEnd - processedCursor);
  const backlogSeconds = track?.sample_rate ? backlogSamples / track.sample_rate : 0;
  return {
    persistedSamples,
    savedSourceEnd,
    processedCursor,
    finalizedWatermark,
    includesGap,
    backlogSamples,
    backlogSeconds,
  };
}

export function formatReadableTranscript(snapshot) {
  if (!snapshot) return '';
  const lines = [
    '# READABLE_PRESENTATION_NOT_RAW_ML_PAYLOAD',
    `# meeting_id=${snapshot.meeting_id} request_id=${snapshot.request_id} status=${snapshot.status} policy=${snapshot.policy}`,
  ];
  for (const seg of snapshot.segments || []) {
    lines.push(`[MAPPED ${seg.start_ms?.toFixed?.(1) ?? seg.start_ms}..${seg.end_ms?.toFixed?.(1) ?? seg.end_ms}ms | track=${seg.track_id} | turn=${seg.turn_id} | seg=${seg.segment_id} r${seg.revision} ${seg.status} | clock=${seg.clock_status}] ${seg.text}`);
  }
  for (const seg of snapshot.unmapped_segments || []) {
    lines.push(`[UNMAPPED samples=${seg.source_sample_start}..${seg.source_sample_end}@${seg.source_sample_rate}Hz | track=${seg.track_id} | seg=${seg.segment_id} r${seg.revision} ${seg.status} | clock=${seg.clock_status}] ${seg.text}`);
  }
  return lines.join('\n') + '\n';
}

export function maskProtectedText(text, privacyMask) {
  return privacyMask ? '[REDACTED — PRIVACY MODE]' : text;
}
