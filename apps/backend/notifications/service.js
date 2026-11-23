import express from "express";
import { randomUUID } from "node:crypto";

/**
 * In-web notifications: stored per recipient in MongoDB and pushed live to the
 * recipient's sockets (room `user:<email>`). Only people who share the project
 * (or the meeting / item) are ever notified, so strangers cannot be spammed.
 */
export const NOTIFICATION_TYPES = new Set([
  "project_added",
  "invite_accepted",
  "invite_declined",
  "member_left",
  "admin_transferred",
  "meeting_processed",
  "meeting_invite",
  "task_assigned",
  "task_deadline",
  "task_cancelled",
  "event_created",
  "event_updated",
  "event_cancelled",
]);

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export const userRoom = (email) => `user:${String(email || "").trim().toLowerCase()}`;

/** Lower-cased emails found inside strings such as "Name <a@b.c>" or "a@b.c". */
export function emailsIn(values = []) {
  const out = new Set();
  for (const value of Array.isArray(values) ? values : [values]) {
    for (const match of String(value || "").match(EMAIL_RE) || []) out.add(match.toLowerCase());
  }
  return out;
}

/** Emails of project members that are new in `after` compared to `before`. */
export function addedMemberEmails(before = [], after = []) {
  const old = new Set((before || []).map((m) => String(m?.email || "").toLowerCase()).filter(Boolean));
  return [...new Set((after || []).map((m) => String(m?.email || "").toLowerCase()).filter(Boolean))]
    .filter((email) => !old.has(email));
}

/**
 * Resolve free-text people ("Trí", "Minh Quân <mq@x.y>", "mq@x.y") to member emails.
 * Plain names match a member's name or one of their comma-separated aliases.
 */
export function resolveMemberEmails(values = [], members = []) {
  const out = emailsIn(values);
  const byName = new Map();
  for (const member of members || []) {
    const email = String(member?.email || "").toLowerCase();
    if (!email) continue;
    const names = [member.name, ...String(member.aliases || "").split(",")];
    for (const name of names) {
      const key = String(name || "").trim().toLowerCase();
      if (key) byName.set(key, email);
    }
  }
  for (const value of Array.isArray(values) ? values : [values]) {
    const plain = String(value || "").replace(/<[^>]*>/g, "").trim().toLowerCase();
    if (plain && byName.has(plain)) out.add(byName.get(plain));
  }
  return out;
}

export function createNotifier({ collection, io = null, now = () => new Date() }) {
  const notify = async (recipients, payload = {}) => {
    if (!collection || !NOTIFICATION_TYPES.has(payload.type)) return [];
    const actor = String(payload.actorEmail || "").toLowerCase();
    const allowed = payload.allowed ? new Set([...payload.allowed].map((e) => String(e).toLowerCase())) : null;
    const emails = [...new Set([...(recipients || [])].map((e) => String(e || "").trim().toLowerCase()))]
      .filter((email) => email && email !== actor && (!allowed || allowed.has(email)));
    if (!emails.length) return [];
    const createdAt = now().toISOString();
    const docs = emails.map((recipient) => ({
      id: randomUUID(),
      recipient,
      type: payload.type,
      title: String(payload.title || "").slice(0, 240),
      actorEmail: actor || null,
      actorName: payload.actorName ? String(payload.actorName).slice(0, 120) : null,
      projectId: payload.projectId || null,
      link: payload.link || null,
      detail: payload.detail || null,
      readAt: null,
      createdAt,
    }));
    const col = await collection();
    await col.insertMany(docs);
    for (const doc of docs) io?.to(userRoom(doc.recipient)).emit("notification:new", publicNotification(doc));
    return docs;
  };

  const list = async (email, { limit = 50 } = {}) => {
    const col = await collection();
    const recipient = String(email).toLowerCase();
    const rows = await col.find({ recipient }).sort({ createdAt: -1 }).limit(Math.min(limit, 200)).toArray();
    const unread = await col.countDocuments({ recipient, readAt: null });
    return { notifications: rows.map(publicNotification), unread };
  };

  const markRead = async (email, ids = null) => {
    const col = await collection();
    const query = { recipient: String(email).toLowerCase(), readAt: null };
    if (Array.isArray(ids)) query.id = { $in: ids.map(String).slice(0, 200) };
    await col.updateMany(query, { $set: { readAt: now().toISOString() } });
  };

  return { notify, list, markRead };
}

export function publicNotification(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
}

/** Fire-and-forget: a failed notification must never fail the action that caused it. */
export function safeNotify(notifier, recipients, payload) {
  if (!notifier) return;
  Promise.resolve()
    .then(() => notifier.notify(recipients, payload))
    .catch((error) => console.warn("[notifications] skipped:", error?.message || error));
}

export function notificationsRouter({ notifier }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    next();
  });
  router.get("/", async (req, res) => {
    try {
      res.set("Cache-Control", "no-store").json(await notifier.list(req.session.user.emailId));
    } catch {
      res.status(503).json({ msg: "Notification service is temporarily unavailable." });
    }
  });
  router.post("/read", async (req, res) => {
    try {
      await notifier.markRead(req.session.user.emailId, Array.isArray(req.body?.ids) ? req.body.ids : null);
      res.json({ ok: true });
    } catch {
      res.status(503).json({ msg: "Notification service is temporarily unavailable." });
    }
  });
  return router;
}
