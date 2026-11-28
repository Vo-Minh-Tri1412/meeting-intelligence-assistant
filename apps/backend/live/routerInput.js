export const ROUTER_INPUT_POLICY = "live-window-v1";
const MAX_TRANSCRIPT_CHARS = 50000;

const byStart = (a, b) => a.start_ms - b.start_ms;

export function recentTranscript(segments) {
  const sorted = [...segments].filter(({ is_final, text }) => is_final && text.trim()).sort(byStart);
  let budget = MAX_TRANSCRIPT_CHARS;
  let start = sorted.length;
  while (start > 0 && (start === sorted.length || sorted[start - 1].text.length + 40 <= budget)) {
    start -= 1;
    budget -= sorted[start].text.length + 40;
  }
  return sorted.slice(start);
}

export function buildRouterInput(segments, pendingSegments, cards, { unmapped = false } = {}) {
  if (unmapped) {
    // Keep each participant's fragments in sample order without implying a clock shared by tracks.
    const tracks = new Map();
    for (const segment of pendingSegments) {
      const key = segment.track_id ?? "";
      if (!tracks.has(key)) tracks.set(key, []);
      tracks.get(key).push(segment);
    }
    const text = [...tracks.values()].map(rows => rows
      .sort((a, b) => a.source_sample_start - b.source_sample_start)
      .map(({ text }) => text).join("\n")).join("\n\n");
    return { text: text.slice(-MAX_TRANSCRIPT_CHARS), context: "", draft_context: "" };
  }
  const pending = [...pendingSegments].sort(byStart);
  const firstStart = pending[0]?.start_ms;
  return {
    text: pending.map(({ text }) => text).join("\n").slice(-MAX_TRANSCRIPT_CHARS),
    context: segments.filter(({ start_ms }) => start_ms < firstStart)
      .map(({ text }) => text).join("\n"),
    draft_context: [...cards].filter(({ status }) => status === "pending").slice(-20)
      .map(({ proposal }) => [proposal.title, proposal.deadline || proposal.start].filter(Boolean).join(" · "))
      .join("\n").slice(-MAX_TRANSCRIPT_CHARS),
  };
}
