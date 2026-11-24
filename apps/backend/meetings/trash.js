// Delete meetings with an undo window (host only, never while someone is in the room).
// Recordings stay in "Uploaded media". Live AI data is removed on purge.
import { Router } from "express";
import { createSoftDelete } from "../data/softDelete.js";

const UUID = /^[a-f0-9-]{36}$/i;

export function createMeetingTrash({ collection, liveProposals = null, liveRuns = null, liveInsights = null, ...options }) {
  return createSoftDelete({
    collection, idField: "meetId", ...options,
    onPurge: async (meetId) => {
      for (const getCollection of [liveProposals, liveRuns, liveInsights]) {
        if (getCollection) await (await getCollection()).deleteMany({ meetingId: meetId });
      }
    },
  });
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function meetingTrashRouter({ trash, collection, isActive = () => false }) {
  const router = Router();
  const route = (handler) => async (req, res) => {
    try {
      if (!req.session?.user?.emailId) throw new HttpError(403, "Please sign in.");
      await handler(req, res);
    } catch (error) {
      if (!res.headersSent) res.status(error.status || 503).json({
        msg: error instanceof HttpError ? error.message : "Unable to delete the meeting right now. Please try again.",
      });
    }
  };
  const parseIds = (body) => {
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(String))] : [];
    if (!ids.length || ids.length > 100 || !ids.every((id) => UUID.test(id))) {
      throw new HttpError(400, "Select between 1 and 100 valid meetings.");
    }
    return ids;
  };
  const requireHost = async (req, meetId, { includeDeleted = false } = {}) => {
    const db = await collection();
    const meeting = await db.findOne({ meetId });
    if (!meeting || (meeting.deletedAt && !includeDeleted)) throw new HttpError(404, "Meeting not found.");
    const me = String(req.session.user.emailId).trim().toLowerCase();
    if (String(meeting.owner?.emailId || "").trim().toLowerCase() !== me) {
      throw new HttpError(403, "Only the host can delete this meeting.");
    }
    return meeting;
  };

  router.post("/trash", route(async (req, res) => {
    const ids = parseIds(req.body);
    for (const id of ids) {
      const meeting = await requireHost(req, id);
      if (isActive(id)) {
        throw new HttpError(409, `Meeting “${meeting.name || id}” is in progress; end it before deleting.`);
      }
    }
    const { undoUntil } = await trash.trash(ids);
    res.json({ ids, undoUntil, undoWindowMs: trash.undoWindowMs });
  }));

  router.post("/restore", route(async (req, res) => {
    const ids = parseIds(req.body);
    for (const id of ids) await requireHost(req, id, { includeDeleted: true });
    const restored = await trash.restore(ids);
    if (restored.length < ids.length) throw new HttpError(410, "The undo window has passed; the meeting was deleted.");
    res.json({ ids: restored });
  }));

  return router;
}
