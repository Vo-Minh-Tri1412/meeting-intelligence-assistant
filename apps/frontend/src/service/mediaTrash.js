import { t } from "../i18n/translate.js";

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

/** "Deleted “title”" for one named item, otherwise "Deleted 3 media" / "Deleted 2 meetings" (translated). */
export function trashLabel(titles = [], noun = "media") {
  if (titles.length === 1 && titles[0]) return t("Deleted “{title}”", { title: titles[0] });
  return t("Deleted {count} {noun}", { count: titles.length, noun: t(noun) });
}

