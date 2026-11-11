import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { MediaJobs } from "../media/jobs.js";
import { mediaRouter } from "../media/routes.js";
import { createMediaTrash } from "../media/trash.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const matches = (row, query) => Object.entries(query).every(([key, value]) =>
  value && typeof value === "object" && "$gt" in value ? row[key] > value.$gt : row[key] === value);
function memoryCollection(rows = []) {
  const documents = new Map(rows.map((row, i) => [row.id ?? `row-${i}`, row]));
  return {
    documents,
    get: async () => ({
      insertOne: async (row) => documents.set(row.id, row),
      deleteOne: async ({ id }) => documents.delete(id),
      findOne: async (query) => [...documents.values()].find((row) => matches(row, query)),
      updateOne: async ({ id }, update) => Object.assign(documents.get(id), update.$set),
      updateMany: async (query, update) => {
        for (const row of documents.values()) if (matches(row, query)) Object.assign(row, update.$set);
      },
      find: (query) => ({ sort() { return this; }, limit() { return this; },
        async toArray() { return [...documents.values()].filter((row) => matches(row, query)); } }),
    }),
  };
}

function fixture({ undoWindowMs = 60 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-media-"));
  const workers = [], killed = [];
  const jobs = new MediaJobs({ root, maxPending: 4,
    launch: () => { const child = new EventEmitter(); workers.push(child); return child; },
    killTree: (child) => { killed.push(child); setImmediate(() => child.emit("close", null)); } });
  const media = memoryCollection(), tasks = memoryCollection([{ id: "t1", sourceMediaId: null }]);
  const trash = createMediaTrash({ jobs, collection: media.get, undoWindowMs,
    linkedCollections: { tasks: tasks.get }, log: () => {} });
  const app = express(); app.use(express.json());
  app.use((req, _, next) => { if (req.headers["x-user"]) req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.use("/media", mediaRouter({ jobs, collection: media.get, maxBytes: 64, trash }));
  return { root, jobs, workers, killed, media, tasks, trash, app };
}
async function serve(app) {
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  return { server, base: `http://127.0.0.1:${server.address().port}/media` };
}
const owner = { "x-user": "owner@example.test", "content-type": "application/json" };
const other = { "x-user": "other@example.test", "content-type": "application/json" };
const post = (url, headers, body) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
async function upload(base) {
  const response = await fetch(base + "/uploads", { method: "POST",
    headers: { "x-user": owner["x-user"], "x-file-name": "meeting.mp4" }, body: "bytes" });
  return (await response.json()).id;
}

test("owner deletes, the item disappears at once, and undo brings it back", async () => {
  const f = fixture({ undoWindowMs: 5000 }), { server, base } = await serve(f.app);
  try {
    const id = await upload(base);
    const deleted = await post(base + "/trash", owner, { ids: [id] });
    assert.equal(deleted.status, 200);
    const body = await deleted.json();
    assert.deepEqual(body.ids, [id]); assert.ok(body.undoUntil > Date.now());
    assert.deepEqual(await (await fetch(base, { headers: owner })).json(), []);
    assert.equal((await fetch(`${base}/${id}`, { headers: owner })).status, 404);
    assert.equal((await fetch(`${base}/${id}/content`, { headers: owner })).status, 404);
    const restored = await post(base + "/restore", owner, { ids: [id] });
    assert.equal(restored.status, 200);
    assert.equal((await (await fetch(base, { headers: owner })).json()).length, 1);
    assert.ok(fs.existsSync(f.jobs.directory(id)));
  } finally { await new Promise((r) => server.close(r)); f.trash.timers.forEach(clearTimeout); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("only the owner/host can delete; bad requests are rejected", async () => {
  const f = fixture(), { server, base } = await serve(f.app);
  try {
    const id = await upload(base);
    assert.equal((await post(base + "/trash", other, { ids: [id] })).status, 404);
    assert.equal((await post(base + "/trash", owner, { ids: [] })).status, 400);
    assert.equal((await post(base + "/trash", owner, {})).status, 400);
    assert.equal((await fetch(base, { headers: owner }).then((r) => r.json())).length, 1);
  } finally { await new Promise((r) => server.close(r)); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("after the undo window the worker is stopped, files and record removed, tasks kept", async () => {
  const f = fixture(), { server, base } = await serve(f.app);
  try {
    const id = await upload(base);
    f.tasks.documents.get("t1").sourceMediaId = id;
    assert.equal(f.workers.length, 1, "processing is running");
    await post(base + "/trash", owner, { ids: [id] });
    await sleep(200);
    assert.equal(f.killed.length, 1, "running worker killed");
    assert.equal(fs.existsSync(path.join(f.root, "runtime", "media", id)), false);
    assert.equal(f.media.documents.has(id), false);
    assert.deepEqual(f.tasks.documents.get("t1"), { id: "t1", sourceMediaId: null }, "task kept, link cleared");
    assert.equal((await post(base + "/restore", owner, { ids: [id] })).status, 404);
    assert.equal(f.jobs.pending.size, 0); assert.equal(f.jobs.running, null);
  } finally { await new Promise((r) => server.close(r)); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("a queued (not yet running) job is dropped without killing anything", async () => {
  const f = fixture();
  try {
    const [a, b] = ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"];
    for (const id of [a, b]) { fs.mkdirSync(f.jobs.directory(id)); (await f.media.get()).insertOne({ id }); }
    f.jobs.enqueue(a); f.jobs.enqueue(b);
    await f.trash.trash([b]); await sleep(150);
    assert.equal(f.killed.length, 0); assert.equal(f.jobs.queue.length, 0);
    assert.equal(fs.existsSync(f.jobs.directory(b)), false); assert.ok(fs.existsSync(f.jobs.directory(a)));
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("restart sweep finishes interrupted deletes", async () => {
  const f = fixture();
  try {
    const id = "33333333-3333-3333-3333-333333333333";
    fs.mkdirSync(f.jobs.directory(id));
    (await f.media.get()).insertOne({ id, deletedAt: Date.now() - 60_000 });
    (await f.media.get()).insertOne({ id: "44444444-4444-4444-4444-444444444444", deletedAt: null });
    assert.equal(await f.trash.sweep(), 1);
    await sleep(100);
    assert.equal(f.media.documents.has(id), false); assert.equal(fs.existsSync(f.jobs.directory(id)), false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
