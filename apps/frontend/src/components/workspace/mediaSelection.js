// Pure helpers for multi-select delete in "Uploaded media".

/** Only the owner/host may delete; shared (view-only) items are never selectable. */
export const canDeleteMedia = (item) => item?.isHost !== false;

export const selectableIds = (items) => items.filter(canDeleteMedia).map((item) => item.id);

export function toggleId(selected, id) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/** Select every visible deletable item, or clear them if they are all selected already. */
export function toggleAll(selected, items) {
  const ids = selectableIds(items);
  const all = ids.length > 0 && ids.every((id) => selected.has(id));
  return all ? new Set() : new Set(ids);
}

/** Drop ids that are no longer listed (deleted elsewhere, filtered out by search/project). */
export const pruneSelection = (selected, items) =>
  new Set([...selected].filter((id) => items.some((item) => item.id === id && canDeleteMedia(item))));
