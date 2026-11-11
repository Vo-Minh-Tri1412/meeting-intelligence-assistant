// App-wide "undo" toast requests. Any page can show one; the toast lives outside page transitions,
// so it survives navigation (e.g. delete on /media/:id, then undo from the workspace list).

const listeners = new Set();

/**
 * @param {{ label: string, durationMs?: number, undo: () => Promise<void>, restoredLabel?: string }} request
 */
export function showUndo({ label, durationMs = 8000, undo, restoredLabel = "Đã hoàn tác." }) {
  const notice = { label, undo, restoredLabel, undoUntil: Date.now() + durationMs };
  for (const listener of [...listeners]) listener(notice);
}

export function onUndo(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whole seconds left in the undo window (never negative). */
export function secondsLeft(undoUntil, now = Date.now()) {
  return Math.max(0, Math.ceil((undoUntil - now) / 1000));
}
