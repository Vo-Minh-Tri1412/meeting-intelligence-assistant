// Notices about deleted/restored media so open lists can refresh (the toast itself is service/undoBus).

const listeners = new Set();

/** kind: "trashed" ({ ids, titles, undoUntil }) or "restored" ({ ids }). */
export function emitMediaTrash(kind, detail) {
  for (const listener of [...listeners]) listener({ kind, ...detail });
}

export function onMediaTrash(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** "Đã xóa “title”" for one named item, otherwise "Đã xóa 3 media" / "Đã xóa 2 cuộc họp". */
export function trashLabel(titles = [], noun = "media") {
  if (titles.length === 1 && titles[0]) return `Đã xóa “${titles[0]}”`;
  return `Đã xóa ${titles.length} ${noun}`;
}

