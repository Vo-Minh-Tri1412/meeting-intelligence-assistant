const WAKE = ["tro", "ly", "oi"];
const WAKE_ALTERNATE = ["tro", "li", "oi"];
const DIRECT = ["hay", "goi", "y", "cho", "toi"];
const wakePhrases = [
  { words: ["xin", "chao", "ai", "oi"] }, { words: ["xin", "chao", "ai"] },
  { words: WAKE }, { words: WAKE_ALTERNATE }, { words: ["ai", "oi"] }, { words: ["ai", "ai", "oi"] },
  { words: ["tro", "ly", "hay"], keepLast: true }, { words: ["tro", "li", "hay"], keepLast: true },
  { words: ["hey", "assistant"] }, { words: DIRECT, keepAll: true },
];
const SILENCE_SECONDS = 2;

function matchCall(text) {
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  while (words.length && /^alo$/i.test(words[0][0])) words.shift();
  const normalized = words.map(([word]) => word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""));
  for (const { words: call, keepLast, keepAll } of wakePhrases) {
    if (!normalized.length || !normalized.slice(0, call.length).every((word, index) => word === call[index])) continue;
    if (normalized.length < call.length) continue;
    const lastWord = words[call.length - 1];
    const remainder = text.slice(lastWord.index + lastWord[0].length).replace(/^[\s,.:;!?…–—-]+/u, "");
    return {
      complete: true,
      question: remainder ? (keepAll ? text : keepLast ? text.slice(lastWord.index) : remainder) : "",
    };
  }
  return normalized.length && wakePhrases.some(({ words: call }) =>
    normalized.length < call.length && normalized.every((word, index) => word === call[index]))
    ? { complete: false } : null;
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
