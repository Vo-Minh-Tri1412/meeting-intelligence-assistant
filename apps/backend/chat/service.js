import express from "express";
import { randomUUID } from "node:crypto";
import { isAcceptedMember, listAccessibleProjects } from "../data/projects.js";
import { getDisplayNamesByEmails } from "../data/users.js";
import { userRoom } from "../notifications/service.js";

/**
 * Project chat: one group conversation per project (`project:<id>`) and direct
 * messages (`dm:<a>|<b>`) between people who share at least one project.
 * Messages are pushed live to every participant's `user:<email>` socket room.
 */
export class ChatError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const MAX_MESSAGE_LENGTH = 2000;
const lower = (value) => String(value || "").trim().toLowerCase();

export function dmConversationId(a, b) {
  const [x, y] = [lower(a), lower(b)].sort();
  return `dm:${x}|${y}`;
}

export function projectConversationId(projectId) {
  return `project:${projectId}`;
}

export function projectParticipants(project) {
  return [...new Set([lower(project?.ownerEmail), ...(project?.members || []).filter(isAcceptedMember).map((m) => lower(m?.email))]
    .filter(Boolean))];
}

/** People the user may message: everyone sharing one of their projects, with a display name. */
export function contactsFromProjects(email, projects = []) {
  const me = lower(email);
  const contacts = new Map();
  for (const project of projects.filter((p) => projectParticipants(p).includes(me))) {
    for (const member of (project.members || []).filter(isAcceptedMember)) {
      const memberEmail = lower(member?.email);
      if (!memberEmail || memberEmail === me) continue;
      const prev = contacts.get(memberEmail);
      contacts.set(memberEmail, {
        email: memberEmail,
        name: prev?.name || member.accountDisplayName || member.name || memberEmail.split("@")[0],
        projectIds: [...(prev?.projectIds || []), project.id],
      });
    }
    const owner = lower(project.ownerEmail);
    if (owner && owner !== me && !contacts.has(owner)) {
      contacts.set(owner, { email: owner, name: owner.split("@")[0], projectIds: [project.id] });
    }
  }
  return [...contacts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Who may read/write a conversation, or null when `email` has no access. */
export function resolveConversation(email, conversationId, projects = []) {
  const me = lower(email);
  const id = String(conversationId || "");
  if (id.startsWith("project:")) {
    const project = projects.find((p) => p.id === id.slice("project:".length));
    if (!project || !projectParticipants(project).includes(me)) return null;
    return { id, kind: "project", projectId: project.id, title: project.name, participants: projectParticipants(project) };
  }
  if (id.startsWith("dm:")) {
    const pair = id.slice(3).split("|");
    if (pair.length !== 2 || !pair.includes(me) || dmConversationId(pair[0], pair[1]) !== id) return null;
    const other = pair[0] === me ? pair[1] : pair[0];
    if (other === me) return null;
    const contact = contactsFromProjects(me, projects).find((c) => c.email === other);
    if (!contact) return null;
    return { id, kind: "dm", projectId: null, title: contact.name, otherEmail: other, participants: [me, other] };
  }
  return null;
}

export function publicMessage(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
}

export function createChat({
  messagesCollection,
  readsCollection,
  projectsCollection,
  usersCollection,
  io = null,
  now = () => new Date(),
  loadProjects = (email) => listAccessibleProjects(email, { projectsCollection, usersCollection }),
  loadMeeting = null,
}) {
  const access = async (email, conversationId) => {
    // In-call chat: `meeting:<meetId>`, readable by the people on that meeting's roster.
    if (String(conversationId || "").startsWith("meeting:") && loadMeeting) {
      const meetId = String(conversationId).slice("meeting:".length);
      const meeting = await loadMeeting(meetId).catch(() => null);
      const participants = [...new Set([meeting?.owner?.emailId, ...(meeting?.participants || [])]
        .map(lower).filter(Boolean))];
      if (!meeting || meeting.deletedAt || !participants.includes(lower(email))) {
        throw new ChatError(404, "Conversation not found.");
      }
      return { id: conversationId, kind: "meeting", projectId: meeting.projectId || null,
        title: meeting.name || "Meeting", participants };
    }
    const projects = await loadProjects(email);
    const conversation = resolveConversation(email, conversationId, projects);
    if (!conversation) throw new ChatError(404, "Conversation not found.");
    return conversation;
  };

  // Messages keep the sender name from when they were sent; show the sender's current name instead.
  const withCurrentNames = async (docs) => {
    const rows = docs.filter(Boolean);
    if (!usersCollection || !rows.length) return docs.map(publicMessage);
    const names = await getDisplayNamesByEmails(rows.map((m) => m.senderEmail), usersCollection);
    return docs.map((doc) => {
      const message = publicMessage(doc);
      const current = message && names[lower(message.senderEmail)];
      return current ? { ...message, senderName: current } : message;
    });
  };

  const lastReadAt = async (email, conversationId) => {
    const row = await (await readsCollection()).findOne({ email: lower(email), conversationId });
    return row?.lastReadAt || "";
  };

  const summarize = async (email, conversation) => {
    const messages = await messagesCollection();
    const [last] = await messages.find({ conversationId: conversation.id }).sort({ createdAt: -1 }).limit(1).toArray();
    const since = await lastReadAt(email, conversation.id);
    const unread = last
      ? await messages.countDocuments({
          conversationId: conversation.id,
          senderEmail: { $ne: lower(email) },
          ...(since ? { createdAt: { $gt: since } } : {}),
        })
      : 0;
    const [lastMessage] = await withCurrentNames([last]);
    return { ...conversation, participants: undefined, lastMessage: lastMessage || null, unread };
  };

  const listConversations = async (email) => {
    const projects = await loadProjects(email);
    const groups = projects.map((p) => resolveConversation(email, projectConversationId(p.id), projects));
    const contacts = contactsFromProjects(email, projects);
    const dms = contacts.map((c) => resolveConversation(email, dmConversationId(email, c.email), projects));
    const all = await Promise.all([...groups, ...dms].filter(Boolean).map((c) => summarize(email, c)));
    const unread = all.reduce((sum, c) => sum + c.unread, 0);
    return {
      conversations: all.sort((a, b) =>
        String(b.lastMessage?.createdAt || "").localeCompare(String(a.lastMessage?.createdAt || ""))),
      unread,
    };
  };

  const listMessages = async (email, conversationId, { before = "", limit = 50 } = {}) => {
    const conversation = await access(email, conversationId);
    const query = { conversationId: conversation.id, ...(before ? { createdAt: { $lt: String(before) } } : {}) };
    const rows = await (await messagesCollection()).find(query).sort({ createdAt: -1 })
      .limit(Math.min(Number(limit) || 50, 100)).toArray();
    return { conversation: { ...conversation, participants: undefined }, messages: await withCurrentNames(rows.reverse()) };
  };

  const send = async (email, conversationId, text, senderName = "") => {
    const body = String(text || "").trim();
    if (!body) throw new ChatError(400, "Message cannot be empty.");
    if (body.length > MAX_MESSAGE_LENGTH) throw new ChatError(400, "Message is too long.");
    const conversation = await access(email, conversationId);
    const message = {
      id: randomUUID(),
      conversationId: conversation.id,
      senderEmail: lower(email),
      senderName: String(senderName || "").slice(0, 120) || null,
      text: body,
      createdAt: now().toISOString(),
    };
    await (await messagesCollection()).insertOne(message);
    await markRead(email, conversation.id, message.createdAt);
    const payload = { message: publicMessage(message), conversation: { ...conversation, participants: undefined } };
    for (const participant of conversation.participants) io?.to(userRoom(participant)).emit("chat:message", payload);
    return payload.message;
  };

  const markRead = async (email, conversationId, at = now().toISOString()) => {
    // find + insert/update instead of upsert: the fixture-mode memory collection has no upsert.
    const reads = await readsCollection();
    const key = { email: lower(email), conversationId };
    if (await reads.findOne(key)) await reads.updateOne(key, { $set: { lastReadAt: at } });
    else await reads.insertOne({ ...key, lastReadAt: at });
  };

  return {
    listConversations,
    listMessages,
    send,
    markRead: async (email, conversationId) => {
      await access(email, conversationId);
      await markRead(email, conversationId);
    },
  };
}

export function chatRouter({ chat }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    next();
  });
  const route = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      res.status(error.status || 503).json({
        msg: error instanceof ChatError ? error.message : "Chat service is temporarily unavailable.",
      });
    }
  };
  const me = (req) => req.session.user.emailId;
  router.get("/conversations", route(async (req, res) => {
    res.set("Cache-Control", "no-store").json(await chat.listConversations(me(req)));
  }));
  router.get("/conversations/:id/messages", route(async (req, res) => {
    res.set("Cache-Control", "no-store")
      .json(await chat.listMessages(me(req), req.params.id, { before: req.query.before, limit: req.query.limit }));
  }));
  router.post("/conversations/:id/messages", route(async (req, res) => {
    res.status(201).json({
      message: await chat.send(me(req), req.params.id, req.body?.text, req.session.user.displayName),
    });
  }));
  router.post("/conversations/:id/read", route(async (req, res) => {
    await chat.markRead(me(req), req.params.id);
    res.json({ ok: true });
  }));
  return router;
}
