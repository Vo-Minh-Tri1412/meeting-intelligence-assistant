import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { actionsRouter } from "../actions/routes.js";

function smartCollection(idKey = "id") {
  const rows = new Map();
  const matchClause = (row, query = {}) => {
    for (const [key, val] of Object.entries(query)) {
      if (key === "$or") {
        if (!val.some((sub) => matchClause(row, sub))) return false;
        continue;
      }
      const field = row[key];
      if (val && typeof val === "object" && !Array.isArray(val) && "$in" in val) {
        if (Array.isArray(field)) {
          if (!field.some((item) => val.$in.includes(item))) return false;
        } else if (!val.$in.includes(field)) {
          return false;
        }
        continue;
      }
      if (Array.isArray(field)) {
        if (!field.includes(val)) return false;
        continue;
      }
      if (field !== val) return false;
    }
    return true;
  };
  return async () => ({
    insertOne: async (row) => rows.set(row[idKey], { ...row }),
    deleteOne: async (query) => {
      const found = [...rows.values()].find((r) => matchClause(r, query));
      if (found) rows.delete(found[idKey]);
    },
    findOne: async (query) => [...rows.values()].find((r) => matchClause(r, query)) || null,
    updateOne: async (query, update) => {
      const found = [...rows.values()].find((r) => matchClause(r, query));
      if (found && update?.$set) Object.assign(found, update.$set);
    },
    find: (query = {}) => ({
      sort() { return this; },
      limit() { return this; },
      async toArray() { return [...rows.values()].filter((r) => matchClause(r, query)); },
    }),
  });
}

test("host approves proposals while non-host meeting participants receive live task & calendar updates", async () => {
  const meetsCol = smartCollection("meetId");
  const tasksCol = smartCollection("id");
  const eventsCol = smartCollection("id");
  const runsCol = smartCollection("id");

  const meetId = "aa606082-189e-4e11-8be3-88bd6995f8d5";
  await (await meetsCol()).insertOne({
    meetId,
    name: "Test1",
    owner: { emailId: "host@example.test", permision: "allow" },
    participants: ["host@example.test", "quan@example.test", "cmm@example.test"],
  });

  const app = express();
  app.use(express.json());
  app.use((req, _, next) => {
    if (req.headers["x-user"]) {
      req.session = { user: { emailId: req.headers["x-user"] } };
    }
    next();
  });
  app.use(
    "/actions",
    actionsRouter({
      tasksCollection: tasksCol,
      eventsCollection: eventsCol,
      runsCollection: runsCol,
      projectRoot: process.cwd(),
      loadMeeting: async (id) => (await meetsCol()).findOne({ meetId: id }),
    }),
  );

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  const hostHeaders = { "x-user": "host@example.test", "content-type": "application/json" };
  const quanHeaders = { "x-user": "quan@example.test", "content-type": "application/json" };
  const cmmHeaders = { "x-user": "cmm@example.test", "content-type": "application/json" };
  const strangerHeaders = { "x-user": "stranger@example.test", "content-type": "application/json" };

  try {
    // Non-host CANNOT approve AI proposals of the meeting.
    const forbiddenApprove = await fetch(`${origin}/actions/proposals/apply`, {
      method: "POST",
      headers: quanHeaders,
      body: JSON.stringify({
        proposalId: "prop-slides",
        operation: "create_task",
        title: "Prepare slides",
        owner: "Minh Quan <quan@example.test>",
        sourceMeetingId: meetId,
      }),
    });
    assert.equal(forbiddenApprove.status, 403);

    // A meeting proposal cannot be applied by leaving its meeting out (that would skip the host check).
    const forged = await fetch(`${origin}/actions/proposals/apply`, {
      method: "POST",
      headers: quanHeaders,
      body: JSON.stringify({ proposalId: "live-forged", operation: "create_task", title: "Prepare slides" }),
    });
    assert.equal(forged.status, 400);
    assert.equal((await (await fetch(`${origin}/actions/state`, { headers: quanHeaders })).json()).tasks.length, 0);

    // Host approves task AND event -> all participants immediately receive updates!
    const hostApproveTask = await fetch(`${origin}/actions/proposals/apply`, {
      method: "POST",
      headers: hostHeaders,
      body: JSON.stringify({
        proposalId: "prop-slides",
        operation: "create_task",
        title: "Prepare presentation slides",
        owner: "Minh Quan <quan@example.test>",
        deadline: "2026-11-08T12:00:00+07:00",
        sourceMeetingId: meetId,
      }),
    });
    assert.equal(hostApproveTask.status, 201);
    const savedTask = (await hostApproveTask.json()).item;

    const hostApproveEvent = await fetch(`${origin}/actions/proposals/apply`, {
      method: "POST",
      headers: hostHeaders,
      body: JSON.stringify({
        proposalId: "prop-demo",
        operation: "create_event",
        title: "Final Rehearsal Call",
        start: "2026-11-09T14:00:00+07:00",
        end: "2026-11-09T15:00:00+07:00",
        participants: ["Minh Tri <host@example.test>", "Minh Quan <quan@example.test>"],
        sourceMeetingId: meetId,
      }),
    });
    assert.equal(hostApproveEvent.status, 201);
    const savedEvent = (await hostApproveEvent.json()).item;

    for (const memberHdr of [quanHeaders, cmmHeaders]) {
      const memberState = await (await fetch(`${origin}/actions/state`, { headers: memberHdr })).json();
      if (memberHdr === quanHeaders) {
        // The assignee receives the task, with who assigned it.
        assert.equal(memberState.tasks.length, 1);
        assert.equal(memberState.tasks[0].id, savedTask.id);
        assert.equal(memberState.tasks[0].isShared, true);
        assert.equal(memberState.tasks[0].canManage, false);
        assert.equal(memberState.tasks[0].createdByEmail, "host@example.test");
        assert.deepEqual(memberState.tasks[0].assigneeEmails, ["quan@example.test"]);
      } else {
        // An assigned task is private to its creator and assignees.
        assert.equal(memberState.tasks.length, 0);
      }
      assert.equal(memberState.events.length, 1);
      assert.equal(memberState.events[0].id, savedEvent.id);
      assert.equal(memberState.events[0].canManage, false);
    }

    // Stranger sees 0 tasks and 0 events
    const strangerState = await (await fetch(`${origin}/actions/state`, { headers: strangerHeaders })).json();
    assert.equal(strangerState.tasks.length, 0);
    assert.equal(strangerState.events.length, 0);

    // 5. Member CAN mark shared task completed, CANNOT cancel task or event
    const markDone = await fetch(`${origin}/actions/tasks/${savedTask.id}`, {
      method: "PATCH",
      headers: quanHeaders,
      body: JSON.stringify({ status: "completed" }),
    });
    assert.equal(markDone.status, 200);
    assert.equal((await markDone.json()).status, "completed");

    const illegalCancelTask = await fetch(`${origin}/actions/tasks/${savedTask.id}`, {
      method: "PATCH",
      headers: quanHeaders,
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.equal(illegalCancelTask.status, 403);

    const illegalCancelEvent = await fetch(`${origin}/actions/events/${savedEvent.id}`, {
      method: "PATCH",
      headers: quanHeaders,
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.equal(illegalCancelEvent.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
