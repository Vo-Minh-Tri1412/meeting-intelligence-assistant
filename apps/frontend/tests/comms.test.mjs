import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeT } from "../src/i18n/translate.js";
import {
  applyIncomingMessage, describeNotification, dmConversationId, initialsOf, mergeMessages, mergeNotifications,
  notificationGroup, timeAgo, totalUnread, withSenderBreaks,
} from "../src/components/comms/commsModel.mjs";

const en = makeT("en");
const vi = makeT("vi");

test("DM ids match the server (sorted, lower-case)", () => {
  assert.equal(dmConversationId("B@x.test", "a@x.test"), "dm:a@x.test|b@x.test");
});

test("notifications read as short sentences in English and Vietnamese", () => {
  const n = { type: "task_assigned", actorName: "Quân", title: "Slides", detail: { deadline: "D" } };
  assert.equal(describeNotification(n, en, (d) => `<${d}>`), "Quân assigned you “Slides” · due <D>");
  assert.equal(describeNotification({ ...n, detail: {} }, vi), "Quân giao cho bạn “Slides”");
  assert.equal(describeNotification({ type: "project_added", actorEmail: "hien@x.test", title: "Web" }, en),
    "hien invited you to project “Web”");
  assert.equal(describeNotification({ type: "event_cancelled", title: "Demo" }, en), "Event “Demo” was cancelled");
  assert.equal(notificationGroup("task_deadline"), "tasks");
  assert.equal(notificationGroup("meeting_invite"), "schedule");
  assert.equal(notificationGroup("project_added"), "projects");
});

test("lists merge without duplicates and keep their order", () => {
  const a = { id: "1", createdAt: "2026-01-01" };
  const b = { id: "2", createdAt: "2026-01-02" };
  assert.deepEqual(mergeNotifications([a], [b, a]).map((x) => x.id), ["2", "1"]);
  assert.deepEqual(mergeMessages([b], [a, b]).map((x) => x.id), ["1", "2"]);
});

test("a live message bumps its conversation and counts unread only when not mine and not open", () => {
  const list = [{ id: "project:p1", kind: "project", title: "Web", unread: 0 }, { id: "x", unread: 2 }];
  const msg = (from) => ({ message: { id: from, conversationId: "project:p1", senderEmail: from, text: "hi" },
    conversation: { id: "project:p1", kind: "project", title: "Web" } });
  let next = applyIncomingMessage(list, msg("quan@x.test"), "me@x.test");
  assert.equal(next[0].id, "project:p1");
  assert.equal(next[0].unread, 1);
  assert.equal(totalUnread(next), 3);
  next = applyIncomingMessage(next, msg("me@x.test"), "me@x.test");
  assert.equal(next[0].unread, 1, "my own message does not add unread");
  next = applyIncomingMessage(next, msg("quan@x.test"), "me@x.test", "project:p1");
  assert.equal(next[0].unread, 0, "open conversation stays read");

  const dm = applyIncomingMessage([], {
    message: { id: "m", conversationId: "dm:a|b", senderEmail: "quan@x.test", senderName: "Quân", text: "yo" },
    conversation: { id: "dm:a|b", kind: "dm", title: "Me" },
  }, "me@x.test");
  assert.equal(dm[0].title, "Quân", "a new DM shows the sender's name to the receiver");
});

test("time labels, initials and sender grouping", () => {
  const now = Date.parse("2026-11-23T10:00:00Z");
  assert.equal(timeAgo("2026-11-23T09:59:40Z", en, now), "now");
  assert.equal(timeAgo("2026-11-23T09:45:00Z", en, now), "15m");
  assert.equal(timeAgo("2026-11-23T07:00:00Z", vi, now), "3 giờ");
  assert.equal(initialsOf("Minh Quân"), "MQ");
  const rows = withSenderBreaks([
    { senderEmail: "a", createdAt: "2026-11-23T10:00:00Z" },
    { senderEmail: "a", createdAt: "2026-11-23T10:01:00Z" },
    { senderEmail: "b", createdAt: "2026-11-23T10:02:00Z" },
  ]);
  assert.deepEqual(rows.map((r) => r.showSender), [true, false, true]);
});

test("workspace header is trimmed: no breadcrumb, no sidebar e-mail or Edit name button", () => {
  const src = fs.readFileSync(new URL("../src/components/workspace/Workspace.jsx", import.meta.url), "utf8");
  assert.ok(!src.includes('className="breadcrumb"'));
  assert.ok(!src.includes("account-email-sub"));
  assert.ok(!src.includes('"Edit name"'));
  // No name under the logo any more: renaming happens in the profile card (avatar menu).
  assert.ok(!src.includes("handleSaveDisplayName") && !src.includes("sidebar-name"));
  const menu = fs.readFileSync(new URL("../src/components/shell/AccountMenu.jsx", import.meta.url), "utf8");
  assert.ok(menu.includes("<ProfileDialog"), "the avatar menu opens the profile card");
  const projects = fs.readFileSync(new URL("../src/components/workspace/ProjectsPanel.jsx", import.meta.url), "utf8");
  assert.ok(!projects.includes("passed to Gemini"));
});

test("project roles: no free-text Role field; admins edit/delete, members leave", () => {
  const src = fs.readFileSync(new URL("../src/components/workspace/ProjectsPanel.jsx", import.meta.url), "utf8");
  assert.ok(!src.includes('t("Role")'), "role is fixed (Admin / Member), not typed");
  assert.ok(src.includes('t("Responsibility")'));
  assert.ok(src.includes("leaveProject") && src.includes("pendingMembers"));
});
