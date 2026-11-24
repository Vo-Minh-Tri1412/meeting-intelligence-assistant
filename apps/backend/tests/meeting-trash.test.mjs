import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import { createMeetingTrash, meetingTrashRouter } from "../meetings/trash.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const matches = (row, query) => Object.entries(query).every(([key, value]) =>
  value && typeof value === "object" && "$gt" in value ? row[key] > value.$gt : row[key] === value);
function memory(rows, idField) {
  const docs = new Map(rows.map((row, i) => [row[idField] ?? i, row]));
  return { docs, get: async () => ({
    findOne: async (q) => [...docs.values()].find((r) => matches(r, q)),
    updateOne: async (q, u) => { const row = [...docs.values()].find((r) => matches(r, q)); if (row) Object.assign(row, u.$set); },
    deleteOne: async (q) => { for (const [k, r] of docs) if (matches(r, q)) { docs.delete(k); return; } },
    deleteMany: async (q) => { for (const [k, r] of [...docs]) if (matches(r, q)) docs.delete(k); },
    find: (q) => ({ toArray: async () => [...docs.values()].filter((r) => matches(r, q)) }),
  }) };
}
async function fixture({ active = new Set(), undoWindowMs = 60 } = {}) {
  const meets = memory([
    { meetId: A, name: "Họp tuần", owner: { emailId: "host@example.test" } },
    { meetId: B, name: "Đang họp", owner: { emailId: "host@example.test" } },
  ], "meetId");
  const proposals = memory([{ id: "p1", meetingId: A }, { id: "p2", meetingId: B }], "id");
  const runs = memory([{ id: "r1", meetingId: A }], "id");
  const insights = memory([{ meetingId: A }, { meetingId: B }], "meetingId");
  const trash = createMeetingTrash({ collection: meets.get, liveProposals: proposals.get, liveRuns: runs.get,
    liveInsights: insights.get, undoWindowMs, log: () => {} });
  const app = express(); app.use(express.json());
  app.use((req, _, next) => { if (req.headers["x-user"]) req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.use("/meeting", meetingTrashRouter({ trash, collection: meets.get, isActive: (id) => active.has(id) }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/meeting`;
  const post = (path, user, body) => fetch(base + path, { method: "POST",
    headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: JSON.stringify(body) });
  return { meets, proposals, runs, insights, trash, post, close: () => new Promise((r) => server.close(r)) };
}

test("host deletes a meeting, undo restores it", async () => {
  const f = await fixture({ undoWindowMs: 5000 });
  try {
    const res = await f.post("/trash", "HOST@example.test", { ids: [A] });
    assert.equal(res.status, 200);
    assert.ok(f.meets.docs.get(A).deletedAt > 0);
    assert.equal((await f.post("/restore", "host@example.test", { ids: [A] })).status, 200);
    assert.equal(f.meets.docs.get(A).deletedAt, null);
  } finally { f.trash.timers.forEach(clearTimeout); await f.close(); }
});

test("non-host, signed-out, invalid ids and live meetings are refused", async () => {
  const f = await fixture({ active: new Set([B]) });
  try {
    assert.equal((await f.post("/trash", "guest@example.test", { ids: [A] })).status, 403);
    assert.equal((await f.post("/trash", null, { ids: [A] })).status, 403);
    assert.equal((await f.post("/trash", "host@example.test", { ids: ["../x"] })).status, 400);
    const live = await f.post("/trash", "host@example.test", { ids: [A, B] });
    assert.equal(live.status, 409); assert.match((await live.json()).msg, /is in progress/);
    assert.equal(f.meets.docs.get(A).deletedAt, undefined, "nothing deleted when one meeting is live");
  } finally { await f.close(); }
});

test("purge removes the meeting and its live proposals, runs and insights", async () => {
  const f = await fixture();
  try {
    await f.post("/trash", "host@example.test", { ids: [A] });
    await sleep(150);
    assert.equal(f.meets.docs.has(A), false); assert.equal(f.meets.docs.has(B), true);
    assert.deepEqual([...f.proposals.docs.keys()], ["p2"]); assert.equal(f.runs.docs.size, 0);
    assert.deepEqual([...f.insights.docs.keys()], [B]);
    assert.equal((await f.post("/restore", "host@example.test", { ids: [A] })).status, 404);
  } finally { await f.close(); }
});

test("restart sweep finishes interrupted meeting deletes", async () => {
  const f = await fixture();
  try {
    f.meets.docs.get(A).deletedAt = Date.now() - 60_000;
    assert.equal(await f.trash.sweep(), 1);
    await sleep(50);
    assert.equal(f.meets.docs.has(A), false);
  } finally { await f.close(); }
});
