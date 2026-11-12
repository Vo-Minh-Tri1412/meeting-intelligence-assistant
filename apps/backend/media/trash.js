// Soft delete for media: hidden immediately, purged (worker stopped, files + record removed) after a
// short undo window. Tasks/events created from the recording are kept; only their source link is cleared.
import { createSoftDelete, UNDO_WINDOW_MS } from "../data/softDelete.js";

export { UNDO_WINDOW_MS };

export function createMediaTrash({ jobs, collection, linkedCollections = {}, ...options }) {
  const unlink = async (getCollection, field, id) => {
    if (!getCollection) return;
    const linked = await getCollection();
    await linked.updateMany({ [field]: id }, { $set: { [field]: null } });
  };
  return createSoftDelete({
    collection, idField: "id", ...options,
    onPurge: async (id) => {
      await jobs.cancel(id);
      await jobs.removeWhenFree(id);
      await unlink(linkedCollections.tasks, "sourceMediaId", id);
      await unlink(linkedCollections.events, "sourceMediaId", id);
      await unlink(linkedCollections.meetings, "latestMediaId", id);
    },
  });
}
