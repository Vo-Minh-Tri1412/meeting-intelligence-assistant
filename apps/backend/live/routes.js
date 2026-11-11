// REST access to live proposals after a meeting (e.g. from the recording page).
//   GET  /live/meetings/:meetingId/proposals            → { isHost, cards }
//   POST /live/meetings/:meetingId/proposals/:id/decision { status: applied|dismissed|pending } (host only)
import express from "express";
import { getMeetingParticipants } from "../data/meets.js";
import { isMeetingHost } from "./socketHandlers.js";

export function liveRouter({ analyzer, loadMeeting, verifyApplied }) {
  const router = express.Router();

  const access = async (req, res) => {
    const email = req.session?.user?.emailId;
    if (!email) {
      res.status(403).json({ msg: "Vui lòng đăng nhập." });
      return null;
    }
    const meeting = await loadMeeting(req.params.meetingId).catch(() => null);
    if (!meeting) {
      res.status(404).json({ msg: "Không tìm thấy cuộc họp." });
      return null;
    }
    const isHost = isMeetingHost(meeting, email);
    if (!isHost && !getMeetingParticipants(meeting).includes(email)) {
      res.status(403).json({ msg: "Bạn không thuộc cuộc họp này." });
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
      res.status(503).json({ msg: "Không tải được đề xuất của cuộc họp." });
    }
  });

  router.post("/meetings/:meetingId/proposals/:id/decision", async (req, res) => {
    try {
      const ctx = await access(req, res);
      if (!ctx) return;
      if (!ctx.isHost) return res.status(403).json({ msg: "Chỉ host mới được duyệt đề xuất." });
      const status = String(req.body?.status || "");
      if (!["applied", "dismissed", "pending"].includes(status)) {
        return res.status(400).json({ msg: "Trạng thái không hợp lệ." });
      }
      let extra = {};
      if (status === "applied") {
        const applied = await verifyApplied(req.params.id);
        if (!applied) return res.status(409).json({ msg: "Chưa thấy task/lịch hẹn được tạo từ đề xuất này." });
        extra = { appliedKind: applied.kind, appliedItemId: applied.id };
      }
      const result = await analyzer.decide(req.params.meetingId, req.params.id, status, ctx.email, extra);
      if (!result.ok) return res.status(409).json({ msg: result.message });
      res.json(result.card);
    } catch {
      res.status(503).json({ msg: "Không cập nhật được đề xuất." });
    }
  });

  return router;
}
