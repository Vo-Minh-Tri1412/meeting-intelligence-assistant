// Soft delete for media: hidden immediately, purged (worker stopped, files + record removed) after a
// short undo window. Tasks/events created from the recording are kept; only their source link is cleared.

export const UNDO_WINDOW_MS = 8000;

export function createMediaTrash({
  jobs, collection, linkedCollections = {}, undoWindowMs = UNDO_WINDOW_MS,
  now = Date.now, log = (...args) => console.warn(...args),
}) {
  const timers = new Map();

  function schedule(id, deletedAt) {
    clearTimeout(timers.get(id));
    const delay = Math.max(0, deletedAt + undoWindowMs - now());
    const timer = setTimeout(() => {
      timers.delete(id);
      purge(id).catch((error) => log(`[media] purge ${id} failed:`, error.message));
    }, delay);
    timer.unref?.();
    timers.set(id, timer);
  }

  /** Hide the items now; returns the time until which they can be restored. */
  async function trash(ids) {
    const db = await collection();
    const deletedAt = now();
    for (const id of ids) {
      await db.updateOne({ id }, { $set: { deletedAt } });
      schedule(id, deletedAt);
    }
    return { deletedAt, undoUntil: deletedAt + undoWindowMs };
  }

  /** Undo a delete that has not been purged yet. Returns the ids that were restored. */
  async function restore(ids) {
    const db = await collection();
    const restored = [];
    for (const id of ids) {
      const document = await db.findOne({ id });
      if (!document?.deletedAt) continue;
      clearTimeout(timers.get(id)); timers.delete(id);
      await db.updateOne({ id }, { $set: { deletedAt: null } });
      restored.push(id);
    }
    return restored;
  }

  async function purge(id) {
    const db = await collection();
    const document = await db.findOne({ id });
    if (!document?.deletedAt) return false; // restored meanwhile
    await jobs.cancel(id);
    await jobs.removeWhenFree(id);
    await db.deleteOne({ id });
    const unlink = async (getCollection, field) => {
      if (!getCollection) return;
      const linked = await getCollection();
      await linked.updateMany({ [field]: id }, { $set: { [field]: null } });
    };
    await unlink(linkedCollections.tasks, "sourceMediaId");
    await unlink(linkedCollections.events, "sourceMediaId");
    await unlink(linkedCollections.meetings, "latestMediaId");
    return true;
  }

  /** After a restart, finish deletes whose undo window was interrupted. */
  async function sweep() {
    const db = await collection();
    const rows = await db.find({ deletedAt: { $gt: 0 } }).toArray();
    for (const row of rows) schedule(row.id, row.deletedAt);
    return rows.length;
  }

  return { trash, restore, purge, sweep, timers, undoWindowMs };
}
