// App-wide notices about deleted media, so the undo toast survives page changes
// (delete on /media/:id, then undo from the workspace list).

const listeners = new Set();

/** kind: "trashed" ({ ids, titles, undoUntil }) or "restored" ({ ids }). */
export function emitMediaTrash(kind, detail) {
  for (const listener of [...listeners]) listener({ kind, ...detail });
}

export function onMediaTrash(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** "Đã xóa 1 media" / "Đã xóa “title”" — short label for the undo toast. */
export function trashLabel(titles = []) {
  if (titles.length === 1 && titles[0]) return `Đã xóa “${titles[0]}”`;
  return `Đã xóa ${titles.length} media`;
}

/** Whole seconds left in the undo window (never negative). */
export function secondsLeft(undoUntil, now = Date.now()) {
  return Math.max(0, Math.ceil((undoUntil - now) / 1000));
}
