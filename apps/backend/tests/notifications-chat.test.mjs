import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import {
  addedMemberEmails, createNotifier, emailsIn, resolveMemberEmails, userRoom,
} from "../notifications/service.js";
import {
  contactsFromProjects, createChat, dmConversationId, projectConversationId, resolveConversation,
} from "../chat/service.js";
import { projectsRouter } from "../projects/routes.js";
import {
  actionsRouter, assertAssignableOwner, buildWorkspaceContext, meetingContextFor,
} from "../actions/routes.js";

// Small in-memory stand-in for a MongoDB collection (the operators these modules use).
function memoryCollection(seed = []) {
  const rows = seed.map((row) => ({ ...row }));
  const matchValue = (actual, expected) => {
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      if ("$in" in expected && !expected.$in.includes(actual)) return false;
      if ("$ne" in expected && actual === expected.$ne) return false;
      if ("$gt" in expected && !(actual > expected.$gt)) return false;
      if ("$lt" in expected && !(actual < expected.$lt)) return false;
      return true;
    }
    return actual === expected;
  };
  const matches = (row, query = {}) => Object.entries(query).every(([key, value]) => {
    if (key === "$or") return value.some((sub) => matches(row, sub));
    return matchValue(row[key] ?? null, value);
  });
  const cursor = (list) => {
    let out = [...list];
    return {
      sort(spec) {
        const [[key, dir]] = Object.entries(spec);
        out.sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0));
        return this;
      },
      limit(n) { out = out.slice(0, n); return this; },
      async toArray() { return out.map((row) => ({ ...row })); },
    };
  };
  const api = {
    rows,
    insertOne: async (row) => { rows.push({ ...row }); return { acknowledged: true, insertedId: row.id }; },
    insertMany: async (list) => { rows.push(...list.map((row) => ({ ...row }))); return { acknowledged: true }; },
    findOne: async (query) => { const row = rows.find((r) => matches(r, query)); return row ? structuredClone(row) : null; },
    find: (query = {}) => cursor(rows.filter((row) => matches(row, query))),
    countDocuments: async (query = {}) => rows.filter((row) => matches(row, query)).length,
    updateOne: async (query, update, options = {}) => {
      const found = rows.find((row) => matches(row, query));
      if (found) Object.assign(found, update.$set || {});
      else if (options.upsert) rows.push({ ...query, ...(update.$set || {}) });
      return { matchedCount: found ? 1 : 0 };
    },
    updateMany: async (query, update) => {
      const list = rows.filter((row) => matches(row, query));
      for (const row of list) Object.assign(row, update.$set || {});
      return { matchedCount: list.length };
    },
  };
  const getter = async () => api;
  getter.rows = rows;
  return getter;
}

const fakeIo = () => {
  const sent = [];
  return { sent, to: (room) => ({ emit: (event, payload) => sent.push({ room, event, payload }) }) };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

const PROJECT = {
  id: "p1",
  name: "Website",
  ownerEmail: "host@x.test",
  members: [
    { name: "Host", email: "host@x.test" },
    { name: "Minh Quân", email: "quan@x.test", aliases: "Ông Quân, Quân" },
    { name: "Hiên", email: "hien@x.test" },
  ],
};

test("email helpers find addresses, new members and spoken names", () => {
  assert.deepEqual([...emailsIn(["Minh Quân <Quan@X.test>", "a@b.co, c@d.io"])], ["quan@x.test", "a@b.co", "c@d.io"]);
  assert.deepEqual(addedMemberEmails([{ email: "a@x.test" }], [{ email: "A@x.test" }, { email: "b@x.test" }]), ["b@x.test"]);
  assert.deepEqual([...resolveMemberEmails(["Ông Quân", "Hiên <hien@x.test>", "Stranger"], PROJECT.members)].sort(),
    ["hien@x.test", "quan@x.test"]);
});

test("notifier skips the actor and anyone outside the allowed circle, pushes live and tracks read state", async () => {
  const collection = memoryCollection();
  const io = fakeIo();
  const notifier = createNotifier({ collection, io });
  const docs = await notifier.notify(["host@x.test", "quan@x.test", "stranger@x.test"], {
    type: "project_added", title: "Website", actorEmail: "host@x.test",
    allowed: new Set(["host@x.test", "quan@x.test"]),
  });
  assert.deepEqual(docs.map((d) => d.recipient), ["quan@x.test"]);
  assert.equal(io.sent[0].room, userRoom("quan@x.test"));
  assert.equal(io.sent[0].event, "notification:new");
  assert.deepEqual(await notifier.notify(["quan@x.test"], { type: "unknown" }), [], "unknown types are ignored");

  let state = await notifier.list("quan@x.test");
  assert.equal(state.unread, 1);
  await notifier.markRead("quan@x.test");
  state = await notifier.list("quan@x.test");
  assert.equal(state.unread, 0);
  assert.ok(state.notifications[0].readAt);
});

test("chat: project group + direct messages only between people who share a project", async () => {
  const other = { id: "p2", name: "Other", ownerEmail: "boss@y.test", members: [{ name: "Boss", email: "boss@y.test" }] };
  const projects = [PROJECT];
  assert.equal(resolveConversation("quan@x.test", projectConversationId("p1"), projects).participants.length, 3);
  assert.equal(resolveConversation("quan@x.test", projectConversationId("p2"), projects), null);
  assert.ok(resolveConversation("quan@x.test", dmConversationId("quan@x.test", "hien@x.test"), projects));
  assert.equal(resolveConversation("quan@x.test", dmConversationId("quan@x.test", "boss@y.test"), [PROJECT, other]), null,
    "no DM with someone from a project you are not in");
  assert.equal(resolveConversation("quan@x.test", "dm:hien@x.test|host@x.test", projects), null, "not your DM");
  assert.deepEqual(contactsFromProjects("quan@x.test", projects).map((c) => c.email), ["hien@x.test", "host@x.test"]);

  const io = fakeIo();
  const chat = createChat({
    messagesCollection: memoryCollection(),
    readsCollection: memoryCollection(),
    io,
    loadProjects: async (email) => [PROJECT, other].filter((p) => p.members.some((m) => m.email === email)),
  });
  const group = projectConversationId("p1");
  await chat.send("quan@x.test", group, "  Hello team  ", "Quân");
  assert.deepEqual(io.sent.map((s) => s.room).sort(), ["user:hien@x.test", "user:host@x.test", "user:quan@x.test"]);
  await assert.rejects(chat.send("boss@y.test", group, "spam"), /Conversation not found/);
  await assert.rejects(chat.send("quan@x.test", group, "   "), /empty/);

  let hien = await chat.listConversations("hien@x.test");
  assert.equal(hien.unread, 1);
  assert.equal(hien.conversations[0].lastMessage.text, "Hello team");
  await chat.markRead("hien@x.test", group);
  hien = await chat.listConversations("hien@x.test");
  assert.equal(hien.unread, 0);
  assert.equal((await chat.listConversations("quan@x.test")).unread, 0, "own messages are never unread");

  const dm = dmConversationId("hien@x.test", "quan@x.test");
  await chat.send("hien@x.test", dm, "Hi Quân");
  const { messages } = await chat.listMessages("quan@x.test", dm);
  assert.equal(messages[0].text, "Hi Quân");
  await assert.rejects(chat.listMessages("host@x.test", dm), /Conversation not found/);
});

test("AI context: meeting purpose, agenda and project info", async () => {
  assert.equal(meetingContextFor({ name: "Sync" }), null);
  assert.deepEqual(meetingContextFor({ name: "Sync", purpose: " Plan sprint 3 " }), { title: "Sync", purpose: "Plan sprint 3" });
  // Agenda and planned length reach the proposal LLM too, even without a purpose.
  assert.deepEqual(
    meetingContextFor({ name: "Sync", agenda: [{ id: "agenda-1", title: " Demo " }, { id: "agenda-2", title: "" }], durationMinutes: 30, outputLanguage: "vi" }),
    { title: "Sync", purpose: "", agenda: ["Demo"], duration_minutes: 30, output_language: "vi" },
  );
  const context = await buildWorkspaceContext("quan@x.test", memoryCollection(), memoryCollection(), {
    projectId: "p1",
    projectsCollection: memoryCollection([PROJECT]),
    usersCollection: null,
    meeting: { meetId: "now", name: "Weekly", purpose: "Decide the launch date" },
  });
  assert.deepEqual(context.meeting, { title: "Weekly", purpose: "Decide the launch date" });
  assert.equal(context.project.description, "");
  assert.deepEqual(context.project.recent_meeting_summaries, []);
});

test("assignee must be in the project; project/task/event changes notify the right people", async () => {
  assert.throws(() => assertAssignableOwner("X <x@y.zz>", new Set(["a@b.c"]), true), /member of this project/);
  assert.doesNotThrow(() => assertAssignableOwner("Ông Quân", new Set(), true), "spoken names stay allowed");

  const calls = [];
  const notifier = { notify: async (recipients, payload) => calls.push({ recipients: [...recipients], ...payload }) };
  const projectsCollection = memoryCollection();
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => {
    req.session = { user: { emailId: req.headers["x-user"], displayName: "" } };
    next();
  });
  app.use("/projects", projectsRouter({ projectsCollection, usersCollection: null, notifier }));
  app.use("/actions", actionsRouter({
    tasksCollection: memoryCollection(),
    eventsCollection: memoryCollection(),
    runsCollection: memoryCollection(),
    projectsCollection,
    usersCollection: null,
    projectRoot: process.cwd(),
    notifier,
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, user = "host@x.test") => {
    const res = await fetch(base + path, {
      method, headers: { "x-user": user, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    await flush();
    return { status: res.status, body: await res.json() };
  };
  const last = () => calls.at(-1);

  try {
    const created = await call("POST", "/projects", { name: "Website", members: [{ name: "Quân", email: "quan@x.test" }] });
    assert.equal(created.status, 201);
    const projectId = created.body.project.id;
    assert.equal(last().type, "project_added");
    assert.deepEqual(last().recipients, ["quan@x.test"]);

    const members = [...created.body.project.members, ...created.body.project.pendingMembers, { name: "Hiên", email: "hien@x.test", aliases: "Hiền" }];
    await call("PATCH", `/projects/${projectId}`, { members });
    assert.deepEqual(last().recipients, ["hien@x.test"], "only the newly added member is notified");
    for (const user of ["quan@x.test", "hien@x.test"]) {
      assert.equal((await call("POST", `/projects/${projectId}/accept`, {}, user)).status, 200);
      assert.equal(last().type, "invite_accepted");
      assert.deepEqual(last().recipients, ["host@x.test"], "the admin hears about it");
    }

    const stranger = await call("POST", "/actions/proposals/apply", {
      proposalId: "t-1", operation: "create_task", projectId, title: "Spam", owner: "Stranger <s@evil.test>",
    });
    assert.equal(stranger.status, 400);
    assert.match(stranger.body.msg, /member of this project/);

    const task = await call("POST", "/actions/proposals/apply", {
      proposalId: "t-2", operation: "create_task", projectId, title: "Write copy", owner: "Hiền",
    });
    assert.equal(task.status, 201);
    assert.equal(last().type, "task_assigned");
    assert.deepEqual(last().recipients, ["hien@x.test"], "spoken alias resolves to the member's email");

    await call("PATCH", `/actions/tasks/${task.body.item.id}`, { deadline: "2026-12-01T17:00:00+07:00" });
    assert.equal(last().type, "task_deadline");
    assert.deepEqual(last().recipients, ["hien@x.test"]);

    const ev = await call("POST", "/actions/proposals/apply", {
      proposalId: "e-1", operation: "create_event", projectId, title: "Demo",
      start: "2026-12-02T09:00:00+07:00", end: "2026-12-02T10:00:00+07:00",
      participants: ["Quân <quan@x.test>", "outsider@evil.test"],
    });
    assert.equal(ev.status, 201);
    assert.equal(last().type, "event_created");
    assert.ok(!last().allowed.has("outsider@evil.test"), "outsiders are filtered by the notifier");

    await call("PATCH", `/actions/events/${ev.body.item.id}`, { status: "cancelled" });
    assert.equal(last().type, "event_cancelled");
    assert.ok(last().recipients.includes("quan@x.test"));
  } finally {
    server.close();
  }
});

test("chat and notifications also work on the MongoDB-free fixture collections", async () => {
  const { createMemoryCollection } = await import("../config/memoryCollection.js");
  const tag = `t${Date.now()}`;
  const store = (name) => { const col = createMemoryCollection(`${name}-${tag}`); return async () => col; };
  const chat = createChat({
    messagesCollection: store("chat_messages"),
    readsCollection: store("chat_reads"),
    loadProjects: async () => [PROJECT],
  });
  const group = projectConversationId("p1");
  const first = await chat.send("quan@x.test", group, "one");
  await new Promise((r) => setTimeout(r, 5));
  await chat.send("quan@x.test", group, "two");
  assert.equal((await chat.listConversations("hien@x.test")).unread, 2);
  await chat.markRead("hien@x.test", group);
  await chat.markRead("hien@x.test", group); // second time updates instead of inserting
  assert.equal((await chat.listConversations("hien@x.test")).unread, 0);
  const older = await chat.listMessages("hien@x.test", group, { before: "9999" });
  assert.equal(older.messages.length, 2);
  const none = await chat.listMessages("hien@x.test", group, { before: first.createdAt });
  assert.equal(none.messages.length, 0);

  const notifier = createNotifier({ collection: store("notifications") });
  await notifier.notify(["quan@x.test"], { type: "task_assigned", title: "X", actorEmail: "host@x.test" });
  assert.equal((await notifier.list("quan@x.test")).unread, 1);
  await notifier.markRead("quan@x.test");
  assert.equal((await notifier.list("quan@x.test")).unread, 0);
});

test("roles: only the admin edits; members leave; admin hands over before leaving; invites can be declined", async () => {
  const calls = [];
  const notifier = { notify: async (recipients, payload) => calls.push({ recipients: [...recipients], ...payload }) };
  const projectsCollection = memoryCollection();
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"], displayName: "" } }; next(); });
  app.use("/projects", projectsRouter({ projectsCollection, usersCollection: null, notifier }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, user = "host@x.test") => {
    const res = await fetch(base + path, {
      method, headers: { "x-user": user, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    await flush();
    return { status: res.status, body: await res.json() };
  };
  try {
    const created = await call("POST", "/projects", {
      name: "Web",
      members: [
        { name: "Host", email: "host@x.test", role: "Owner" },
        { name: "Quân", email: "quan@x.test", responsibility: "Slides", status: "accepted" },
        { name: "Hiên", email: "hien@x.test" },
      ],
    });
    const id = created.body.project.id;
    assert.equal(created.body.project.members[0].isAdmin, true);
    assert.equal(created.body.project.members[0].responsibility, "", "rank words are not responsibilities");
    assert.equal(created.body.project.pendingMembers.length, 2, "the client cannot mark people as accepted");

    assert.equal((await call("POST", `/projects/${id}/accept`, {}, "quan@x.test")).status, 200);
    assert.equal((await call("POST", `/projects/${id}/accept`, {}, "quan@x.test")).status, 404, "only once");
    const asMember = (await call("GET", "/projects", undefined, "quan@x.test")).body.projects[0];
    assert.equal(asMember.isAdmin, false);
    assert.deepEqual(asMember.pendingMembers, [], "members do not see pending invitations");
    assert.equal((await call("PATCH", `/projects/${id}`, { name: "Mine" }, "quan@x.test")).status, 403);

    // Declining removes the invitation
    assert.equal((await call("POST", `/projects/${id}/decline`, {}, "hien@x.test")).status, 200);
    assert.equal(calls.at(-1).type, "invite_declined");
    assert.deepEqual((await call("GET", "/projects/invites", undefined, "hien@x.test")).body.invites, []);

    // Admin cannot leave, hands over to Quân, then leaves as a member
    assert.equal((await call("POST", `/projects/${id}/leave`)).status, 400);
    assert.equal((await call("POST", `/projects/${id}/transfer`, { email: "hien@x.test" })).status, 400);
    const handed = await call("POST", `/projects/${id}/transfer`, { email: "quan@x.test" });
    assert.equal(handed.status, 200);
    assert.equal(calls.at(-1).type, "admin_transferred");
    assert.equal((await call("PATCH", `/projects/${id}`, { name: "Again" })).status, 403, "old admin lost edit rights");
    assert.equal((await call("POST", `/projects/${id}/leave`)).status, 200);
    assert.equal(calls.at(-1).type, "member_left");
    assert.deepEqual(calls.at(-1).recipients, ["quan@x.test"]);
    assert.equal((await call("GET", "/projects")).body.projects.length, 0);
  } finally {
    server.close();
  }
});

test("tasks with several assignees: only creator + assignees see them, each assignee is notified", async () => {
  const calls = [];
  const notifier = { notify: async (recipients, payload) => calls.push({ recipients: [...recipients], ...payload }) };
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"], displayName: "Host" } }; next(); });
  app.use("/actions", actionsRouter({
    tasksCollection: memoryCollection(),
    eventsCollection: memoryCollection(),
    runsCollection: memoryCollection(),
    projectsCollection: memoryCollection([PROJECT]),
    usersCollection: null,
    projectRoot: process.cwd(),
    notifier,
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, user = "host@x.test") => {
    const res = await fetch(base + path, {
      method, headers: { "x-user": user, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    await flush();
    return { status: res.status, body: await res.json() };
  };
  const tasksOf = async (user) => (await call("GET", "/actions/state", null, user)).body.tasks.map((t) => t.title);

  try {
    const assigned = await call("POST", "/actions/proposals/apply", {
      proposalId: "m-1", operation: "create_task", projectId: "p1", title: "Shared work",
      owner: "Minh Quân <quan@x.test>, Hiên <hien@x.test>",
    });
    assert.equal(assigned.status, 201);
    assert.deepEqual(assigned.body.item.assigneeEmails, ["quan@x.test", "hien@x.test"]);
    assert.equal(assigned.body.item.createdByEmail, "host@x.test");
    const notice = calls.at(-1);
    assert.equal(notice.type, "task_assigned");
    assert.deepEqual(notice.recipients.sort(), ["hien@x.test", "quan@x.test"], "every assignee, not the creator");

    await call("POST", "/actions/proposals/apply", {
      proposalId: "m-2", operation: "create_task", projectId: "p1", title: "Only Quân", owner: "Minh Quân <quan@x.test>",
    });
    await call("POST", "/actions/proposals/apply", {
      proposalId: "m-3", operation: "create_task", projectId: "p1", title: "Anyone",
    });

    assert.deepEqual((await tasksOf("host@x.test")).sort(), ["Anyone", "Only Quân", "Shared work"], "the creator sees all three");
    assert.deepEqual((await tasksOf("quan@x.test")).sort(), ["Anyone", "Only Quân", "Shared work"]);
    assert.deepEqual((await tasksOf("hien@x.test")).sort(), ["Anyone", "Shared work"], "not assigned to Only Quân");

    // An assignee can finish the task; someone who cannot see it cannot touch it.
    const onlyQuan = (await call("GET", "/actions/state", null, "quan@x.test")).body.tasks.find((t) => t.title === "Only Quân");
    assert.equal((await call("PATCH", `/actions/tasks/${onlyQuan.id}`, { status: "completed" }, "hien@x.test")).status, 404);
    assert.equal((await call("PATCH", `/actions/tasks/${onlyQuan.id}`, { status: "completed" }, "quan@x.test")).status, 200);
  } finally {
    server.close();
  }
});
