// Pure helpers for the media player (kept apart from React so they can be tested with node --test).

/** Same recording, possibly a better file: only the query (e.g. `?v=<mtime>`) differs. */
export function sameMedia(previous, next) {
  if (!previous || !next) return false;
  return String(previous).split("?")[0] === String(next).split("?")[0];
}

/**
 * A raw browser-recorded WebM reports `Infinity` until the indexed copy is ready, so fall back to the
 * server's duration; 0 means "not known yet".
 */
export function effectiveDuration(elementDuration, fallback) {
  if (Number.isFinite(elementDuration) && elementDuration > 0) return elementDuration;
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

/** Clamp a seek target; an unknown duration must not pin every seek to 0. */
export function clampSeek(seconds, duration) {
  const target = Number.isFinite(seconds) ? seconds : 0;
  const max = Number.isFinite(duration) && duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.min(max, target));
}
