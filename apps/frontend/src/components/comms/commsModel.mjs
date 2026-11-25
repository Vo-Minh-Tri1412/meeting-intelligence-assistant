// Pure helpers for notifications and chat (tested in tests/comms.test.mjs).

export const dmConversationId = (a, b) => {
  const [x, y] = [String(a || "").toLowerCase(), String(b || "").toLowerCase()].sort();
  return `dm:${x}|${y}`;
};
export const projectConversationId = (projectId) => `project:${projectId}`;

/** Short sentence for a notification. `t` is the i18n function; `when` formats dates. */
export function describeNotification(n, t, when = (value) => value) {
  const who = n.actorName || (n.actorEmail ? n.actorEmail.split("@")[0] : t("Someone"));
  const title = n.title || "";
  const d = n.detail || {};
  switch (n.type) {
    case "project_added": return t("{who} invited you to project “{title}”", { who, title });
    case "invite_accepted": return t("{who} joined “{title}”", { who, title });
    case "invite_declined": return t("{who} declined to join “{title}”", { who, title });
    case "member_left": return t("{who} left “{title}”", { who, title });
    case "meeting_processed": return d.status === "COMPLETE"
      ? t("Transcripts of “{title}” are ready", { title })
      : t("Processing of “{title}” stopped ({status})", { title, status: d.status || "" });
    case "admin_transferred": return t("{who} made you admin of “{title}”", { who, title });
    case "meeting_invite": return t("{who} invited you to meeting “{title}”", { who, title });
    case "task_assigned": return d.deadline
      ? t("{who} assigned you “{title}” · due {date}", { who, title, date: when(d.deadline) })
      : t("{who} assigned you “{title}”", { who, title });
    case "task_deadline": return d.deadline
      ? t("Deadline of “{title}” moved to {date}", { title, date: when(d.deadline) })
      : t("Deadline of “{title}” was removed", { title });
    case "task_cancelled": return t("Task “{title}” was cancelled", { title });
    case "event_created": return t("New event “{title}” · {date}", { title, date: when(d.start) });
    case "event_updated": return t("Event “{title}” moved to {date}", { title, date: when(d.start) });
    case "event_cancelled": return t("Event “{title}” was cancelled", { title });
    default: return title;
  }
}

/** Notification filter tabs on the notifications page. */
export function notificationGroup(type = "") {
  if (type.startsWith("task")) return "tasks";
  if (type.startsWith("event") || type.startsWith("meeting")) return "schedule";
  return "projects";
}

/** Newest first, no duplicate ids (a live push may race with a reload). */
export function mergeNotifications(list = [], incoming = []) {
  const byId = new Map();
  for (const item of [...incoming, ...list]) if (item?.id && !byId.has(item.id)) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Oldest first, no duplicate ids. */
export function mergeMessages(list = [], incoming = []) {
  const byId = new Map();
  for (const item of [...list, ...incoming]) if (item?.id) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/**
 * Apply a live chat message to the conversation list: update its preview, bump it to the top and
 * count it unread unless it is mine or that conversation is open right now.
 */
export function applyIncomingMessage(conversations = [], { message, conversation }, me, openId = "") {
  const mine = String(message.senderEmail || "").toLowerCase() === String(me || "").toLowerCase();
  const isOpen = openId === message.conversationId;
  const existing = conversations.find((c) => c.id === message.conversationId);
  // The server describes a DM from the sender's side; the receiver sees the sender's name.
  const fromOther = conversation?.kind === "dm" && !mine;
  const base = existing || {
    ...conversation,
    unread: 0,
    title: fromOther ? (message.senderName || String(message.senderEmail).split("@")[0]) : (conversation?.title || ""),
    otherEmail: fromOther ? message.senderEmail : conversation?.otherEmail,
  };
  const updated = {
    ...base,
    lastMessage: message,
    unread: mine || isOpen ? (isOpen ? 0 : base.unread || 0) : (base.unread || 0) + 1,
  };
  return [updated, ...conversations.filter((c) => c.id !== message.conversationId)];
}

export const totalUnread = (conversations = []) => conversations.reduce((sum, c) => sum + (c.unread || 0), 0);

/** "now", "5m", "3h", "2d" or a short date. */
export function timeAgo(iso, t, now = Date.now(), locale = undefined) {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return t("now");
  if (minutes < 60) return t("{n}m", { n: minutes });
  if (minutes < 24 * 60) return t("{n}h", { n: Math.floor(minutes / 60) });
  if (minutes < 7 * 24 * 60) return t("{n}d", { n: Math.floor(minutes / 1440) });
  return new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" });
}

export const initialsOf = (label = "") => {
  const parts = String(label || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : (parts[0] || "?").slice(0, 2)) || "?").toUpperCase();
};

/** Group consecutive messages by the same sender (to show the name once). */
export function withSenderBreaks(messages = []) {
  return messages.map((m, i) => ({
    ...m,
    showSender: i === 0 || messages[i - 1].senderEmail !== m.senderEmail
      || new Date(m.createdAt) - new Date(messages[i - 1].createdAt) > 5 * 60 * 1000,
  }));
}
