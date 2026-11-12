import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { actionsRouter } from "../actions/routes.js";
import { createProjectTrash, projectsRouter } from "../projects/routes.js";
import { createSoftDelete } from "../data/softDelete.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function memory(seed = []) {
  const rows = new Map(seed.map((row) => [row.id, { ...row }]));
  const match = (row, query = {}) => Object.entries(query).every(([key, value]) => {
    if (key === "$or") return value.some((sub) => match(row, sub));
    if (value && typeof value === "object" && "$in" in value) return value.$in.includes(row[key]);
    if (value && typeof value === "object" && "$gt" in value) return row[key] > value.$gt;
    return row[key] === value;
  });
  const get = async () => ({
    insertOne: async (row) => rows.set(row.id, { ...row }),
    findOne: async (query) => [...rows.values()].find((row) => match(row, query)) || null,
    updateOne: async (query, update) => { const row = [...rows.values()].find((r) => match(r, query)); if (row) Object.assign(row, update.$set); },
    updateMany: async (query, update) => { for (const row of rows.values()) if (match(row, query)) Object.assign(row, update.$set); },
    deleteOne: async (query) => { for (const [k, r] of rows) if (match(r, query)) { rows.delete(k); return; } },
    find: (query = {}) => ({ sort() { return this; }, limit() { return this; },
      async toArray() { return [...rows.values()].filter((row) => match(row, query)); } }),
  });
  return { rows, get };
}

async function fixture({ undoWindowMs = 60 } = {}) {
  const projects = memory([
    { id: "p1", name: "Đồ án", ownerEmail: "owner@x.test", members: [{ email: "mem@x.test" }] },
    { id: "p2", name: "Khác", ownerEmail: "mem@x.test", members: [{ email: "owner@x.test" }] },
  ]);
  const tasks = memory([
    { id: "t1", title: "Viết báo cáo", ownerEmail: "owner@x.test", status: "open", projectId: "p1", updatedAt: "2" },
    { id: "t2", title: "Task của người khác", ownerEmail: "mem@x.test", status: "open", projectId: "p2", updatedAt: "1" },
  ]);
  const events = memory([{ id: "e1", title: "Họp", ownerEmail: "owner@x.test", status: "scheduled", projectId: "p1" }]);
  const meets = memory([{ id: "m1", meetId: "m1", projectId: "p1" }]);
  const taskTrash = createSoftDelete({ collection: tasks.get, idField: "id", undoWindowMs, log: () => {} });
  const projectTrash = createProjectTrash({ collection: projects.get, undoWindowMs, log: () => {},
    linkedCollections: { tasks: tasks.get, events: events.get, meets: meets.get } });
  const app = express(); app.use(express.json());
  app.use((req, _, next) => { if (req.headers["x-user"]) req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.use("/projects", projectsRouter({ projectsCollection: projects.get, usersCollection: null, trash: projectTrash }));
  app.use("/actions", actionsRouter({ tasksCollection: tasks.get, eventsCollection: events.get, runsCollection: memory().get,
    projectsCollection: projects.get, projectRoot: process.cwd(), runTranscriptJob: async () => ({}), taskTrash }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, path, user, body) => fetch(base + path, { method,
    headers: { "content-type": "application/json", "x-user": user }, body: body && JSON.stringify(body) });
  const state = async (user) => (await call("GET", "/actions/state", user)).json();
  return { projects, tasks, events, meets, taskTrash, projectTrash, call, state, close: () => new Promise((r) => server.close(r)) };
}

test("task delete hides it everywhere, undo brings it back, purge removes it", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("POST", "/actions/tasks/trash", "owner@x.test", { ids: ["t1"] })).status, 200);
    assert.ok(!(await f.state("owner@x.test")).tasks.some((t) => t.id === "t1"), "hidden from /actions/state");
    assert.equal((await f.call("PATCH", "/actions/tasks/t1", "owner@x.test", { status: "completed" })).status, 404);
    assert.equal((await f.call("POST", "/actions/tasks/restore", "owner@x.test", { ids: ["t1"] })).status, 200);
    assert.ok((await f.state("owner@x.test")).tasks.some((t) => t.id === "t1"));
    await f.call("POST", "/actions/tasks/trash", "owner@x.test", { ids: ["t1"] });
    await sleep(150);
    assert.equal(f.tasks.rows.has("t1"), false);
    assert.equal((await f.call("POST", "/actions/tasks/restore", "owner@x.test", { ids: ["t1"] })).status, 404);
  } finally { await f.close(); }
});

test("only the task owner or project owner can delete a task", async () => {
  const f = await fixture();
  try {
    // owner@x.test sees t2 through project p2 (a member there) but does not manage it.
    const refused = await f.call("POST", "/actions/tasks/trash", "owner@x.test", { ids: ["t2"] });
    assert.equal(refused.status, 403); assert.match((await refused.json()).msg, /Only the task creator/);
    assert.equal((await f.call("POST", "/actions/tasks/trash", "owner@x.test", { ids: [] })).status, 400);
    assert.equal((await f.call("POST", "/actions/tasks/trash", "owner@x.test", { ids: ["nope"] })).status, 404);
  } finally { f.taskTrash.timers.forEach(clearTimeout); await f.close(); }
});

test("project delete: owner only, undo works, purge keeps linked items but clears projectId", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("POST", "/projects/trash", "mem@x.test", { ids: ["p1"] })).status, 403);
    assert.equal((await f.call("DELETE", "/projects/p1", "owner@x.test")).status, 200);
    const listed = await (await f.call("GET", "/projects", "owner@x.test")).json();
    assert.ok(!JSON.stringify(listed).includes("\"p1\""), "hidden from the project list");
    assert.equal((await f.call("PATCH", "/projects/p1", "owner@x.test", { name: "x" })).status, 404);
    assert.equal((await f.call("POST", "/projects/restore", "owner@x.test", { ids: ["p1"] })).status, 200);
    assert.ok(JSON.stringify(await (await f.call("GET", "/projects", "owner@x.test")).json()).includes("\"p1\""));
    await f.call("POST", "/projects/trash", "owner@x.test", { ids: ["p1"] });
    await sleep(150);
    assert.equal(f.projects.rows.has("p1"), false);
    assert.equal(f.tasks.rows.get("t1").projectId, null);
    assert.equal(f.events.rows.get("e1").projectId, null);
    assert.equal(f.meets.rows.get("m1").projectId, null);
    assert.equal(f.tasks.rows.get("t2").projectId, "p2", "other projects untouched");
  } finally { await f.close(); }
});
