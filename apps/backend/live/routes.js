// REST access to live proposals after a meeting (e.g. from the recording page).
//   GET  /live/meetings/:meetingId/proposals            → { isHost, cards }
//   POST /live/meetings/:meetingId/proposals/:id/decision { status: applied|dismissed|pending } (host only)
import express from "express";
import { normalizeMeetingEmail } from "../data/meets.js";
import { isMeetingHost } from "./socketHandlers.js";

export function liveRouter({ analyzer, loadMeeting, verifyApplied, listCalendarDrafts = async () => [] }) {
  const router = express.Router();

  router.get("/calendar-drafts", async (req, res) => {
    const email = req.session?.user?.emailId;
    if (!email) return res.status(403).json({ msg: "Please sign in." });
    try {
      res.set("Cache-Control", "no-store").json({ drafts: await listCalendarDrafts(email) });
    } catch {
      res.status(503).json({ msg: "Unable to load the meeting's proposals." });
    }
  });

  const access = async (req, res) => {
    const email = req.session?.user?.emailId;
    if (!email) {
      res.status(403).json({ msg: "Please sign in." });
      return null;
    }
    const meeting = await loadMeeting(req.params.meetingId).catch(() => null);
    if (!meeting) {
      res.status(404).json({ msg: "Meeting not found." });
      return null;
    }
    const isHost = isMeetingHost(meeting, email);
    const moderators = Array.isArray(meeting.moderators)
      ? meeting.moderators.map(normalizeMeetingEmail)
      : [];
    if (!isHost && !moderators.includes(normalizeMeetingEmail(email))) {
      res.status(403).json({ msg: "You are not part of this meeting." });
      return null;
    }
    return { email, isHost };
  };

  router.get("/meetings/:meetingId/proposals", async (req, res) => {
    try {
      const ctx = await access(req, res);
      if (!ctx) return;
      const { cards } = await analyzer.snapshot(req.params.meetingId);
      res.set("Cache-Control", "no-store").json({ isHost: ctx.isHost, cards });
    } catch {
      res.status(503).json({ msg: "Unable to load the meeting's proposals." });
    }
  });

  router.post("/meetings/:meetingId/proposals/:id/decision", async (req, res) => {
    try {
      const ctx = await access(req, res);
      if (!ctx) return;
      if (!ctx.isHost) return res.status(403).json({ msg: "Only the host can review proposals." });
      const status = String(req.body?.status || "");
      if (!["applied", "dismissed", "pending"].includes(status)) {
        return res.status(400).json({ msg: "Invalid status." });
      }
      let extra = {};
      if (status === "applied") {
        const applied = await verifyApplied(req.params.id);
        if (!applied) return res.status(409).json({ msg: "No task or event has been created from this proposal yet." });
        extra = { appliedKind: applied.kind, appliedItemId: applied.id, ...(applied.start && { appliedStart: applied.start }) };
      }
      const result = await analyzer.decide(req.params.meetingId, req.params.id, status, ctx.email, extra);
      if (!result.ok) return res.status(409).json({ msg: result.message });
      res.json(result.card);
    } catch {
      res.status(503).json({ msg: "Unable to update the proposal." });
    }
  });

  return router;
}
