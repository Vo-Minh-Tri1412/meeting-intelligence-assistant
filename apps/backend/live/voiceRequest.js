const WAKE = ["tro", "ly", "oi"];
const WAKE_ALTERNATE = ["tro", "li", "oi"];
const DIRECT = ["hay", "goi", "y", "cho", "toi"];
const SILENCE_SECONDS = 2;

function matchCall(text) {
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const normalized = words.map(([word]) => word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""));
  for (const call of [WAKE, WAKE_ALTERNATE, DIRECT]) {
    if (!normalized.length || !normalized.slice(0, call.length).every((word, index) => word === call[index])) continue;
    if (normalized.length < call.length) return { complete: false };
    const lastWord = words[call.length - 1];
    const remainder = text.slice(lastWord.index + lastWord[0].length).replace(/^[\s,.:;!?…–—-]+/u, "");
    return {
      complete: true,
      question: remainder ? (call === DIRECT ? text : remainder) : "",
    };
  }
  return null;
}

// The decoder can confirm silence past a gap even when contiguous audio coverage has stopped.
export function collectVoiceRequests(current, { track, result, eof, speechFinalizedThrough = result.finalized, gapStart = null }) {
  const silenceSamples = SILENCE_SECONDS * track.sample_rate;
  const requests = [];
  if (gapStart != null) current = null;
  function finish() {
    if (current?.call.complete) {
      requests.push({
        id: `${track.track_id}:${current.firstKey}`,
        question: current.call.question,
        segmentIds: current.keys.map((key) => `${track.track_id}:${key}`),
      });
    }
    current = null;
  }

  for (const row of result.rows) {
    if (row.status !== "FINAL" || row.disposition === "RETRACTED" || !row.text?.trim()) continue;
    if (gapStart != null && row.source_sample_start < gapStart) continue;
    if (current && row.source_sample_start - current.end >= silenceSamples) finish();
    if (current?.keys.includes(row.key)) continue;
    const text = current ? `${current.text} ${row.text.trim()}` : row.text.trim();
    const call = matchCall(text);
    if (call) {
      current = {
        call, text, firstKey: current?.firstKey ?? row.key,
        keys: [...(current?.keys || []), row.key], end: row.source_sample_end,
      };
    } else {
      current = null;
      const fresh = matchCall(row.text.trim());
      if (fresh) current = { call: fresh, text: row.text.trim(), firstKey: row.key, keys: [row.key], end: row.source_sample_end };
    }
  }
  if (current && (eof || speechFinalizedThrough - current.end >= silenceSamples)) finish();
  return { current, requests };
}
