// Generic soft delete: rows get `deletedAt` (hidden at once) and are purged after a short undo
// window. `onPurge(id)` removes everything that belongs to the row before the row itself goes.

export const UNDO_WINDOW_MS = 8000;

export function createSoftDelete({
  collection, idField = "id", onPurge = async () => {}, undoWindowMs = UNDO_WINDOW_MS,
  now = Date.now, log = (...args) => console.warn(...args),
}) {
  const timers = new Map();
  const key = (id) => ({ [idField]: id });

  function schedule(id, deletedAt) {
    clearTimeout(timers.get(id));
    const timer = setTimeout(() => {
      timers.delete(id);
      purge(id).catch((error) => log(`[soft-delete] purge ${id} failed:`, error.message));
    }, Math.max(0, deletedAt + undoWindowMs - now()));
    timer.unref?.();
    timers.set(id, timer);
  }

  /** Hide the rows now; returns the time until which they can be restored. */
  async function trash(ids) {
    const db = await collection();
    const deletedAt = now();
    for (const id of ids) {
      await db.updateOne(key(id), { $set: { deletedAt } });
      schedule(id, deletedAt);
    }
    return { deletedAt, undoUntil: deletedAt + undoWindowMs };
  }

  /** Undo a delete that has not been purged yet. Returns the ids that were restored. */
  async function restore(ids) {
    const db = await collection();
    const restored = [];
    for (const id of ids) {
      const row = await db.findOne(key(id));
      if (!row?.deletedAt) continue;
      clearTimeout(timers.get(id)); timers.delete(id);
      await db.updateOne(key(id), { $set: { deletedAt: null } });
      restored.push(id);
    }
    return restored;
  }

  async function purge(id) {
    const db = await collection();
    const row = await db.findOne(key(id));
    if (!row?.deletedAt) return false; // restored meanwhile
    await onPurge(id, row);
    await db.deleteOne(key(id));
    return true;
  }

  /** After a restart, finish deletes whose undo window was interrupted. */
  async function sweep() {
    const db = await collection();
    const rows = await db.find({ deletedAt: { $gt: 0 } }).toArray();
    for (const row of rows) schedule(row[idField], row.deletedAt);
    return rows.length;
  }

  return { trash, restore, purge, sweep, timers, undoWindowMs };
}
