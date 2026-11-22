import assert from "node:assert/strict";
import { test } from "node:test";
import { findMatchingCard, normalizeTitle, sameIntent } from "../live/dedupe.js";
import { createLiveAnalyzer } from "../live/analyzer.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";

const draft = (over = {}) => ({
  proposal_id: "p1", operation: "create_event", title: "Họp lại team thứ 6",
  start: "2026-11-13T09:00:00+07:00", end: "2026-11-13T10:00:00+07:00", ...over,
});

test("normalizeTitle strips Vietnamese diacritics", () => {
  assert.equal(normalizeTitle("Đặt lịch Họp lại!"), "dat lich hop lai");
});

test("sameIntent matches reworded drafts and rejects different days or operations", () => {
  assert.ok(sameIntent(draft(), draft({ title: "Họp lại team vào thứ 6", start: "2026-11-13T14:00:00+07:00" })));
  assert.ok(!sameIntent(draft(), draft({ start: "2026-11-16T09:00:00+07:00" })));
  assert.ok(!sameIntent(draft(), draft({ operation: "create_task" })));
  assert.ok(!sameIntent(draft(), draft({ title: "Gửi báo cáo tài chính" })));
});

test("findMatchingCard follows supersedes_proposal_id and prefers pending cards", () => {
  const cards = [
    { id: "a", status: "dismissed", llmIds: ["x"], proposal: draft() },
    { id: "b", status: "pending", llmIds: ["y"], proposal: draft() },
  ];
  assert.equal(findMatchingCard(cards, draft({ proposal_id: "z" })).id, "b");
  assert.equal(findMatchingCard(cards, draft({ title: "khác hẳn", supersedes_proposal_id: "x" })).id, "a");
});

function fixture(results) {
  const emitted = [];
  const saved = new Map();
  const runs = [];
  let clock = 1_000_000;
  const io = { to: () => ({ emit: (event, payload) => emitted.push({ event, payload }) }) };
  const analyzer = createLiveAnalyzer({
    io,
    store: {
      loadCards: async () => [],
      saveCard: async (c) => saved.set(c.id, structuredClone(c)),
      saveRun: async (r) => runs.push(r),
      listRuns: async () => runs,
    },
    runJob: async () => {
      const next = results.shift();
      if (next instanceof Error) throw next;
      return { proposal_batch: { summary: "ok", result: "proposals", proposals: next } };
    },
    loadMeeting: async () => ({ owner: { emailId: "host@x.com" } }),
    loadContext: async () => ({ events: [{ id: "e1", title: "Busy", start: "2026-11-13T09:30:00+07:00", end: "2026-11-13T11:00:00+07:00" }] }),
    findOverlaps: (events, s, e) => events.filter((ev) => Date.parse(ev.start) < Date.parse(e) && Date.parse(s) < Date.parse(ev.end)),
    tickMs: 1e9,
    now: () => clock,
    roomSize: () => 1,
  });
  const say = (id, text) => analyzer.onTranscript("m1", {
    segment: { segment_id: id, revision: 1, start_ms: 0, end_ms: 10, speaker_id: null, text, is_final: true },
  });
  return { analyzer, emitted, saved, runs, say, tick: (ms) => { clock += ms; } };
}

test("analyzer creates, merges and ignores decided proposals across runs", async () => {
  const f = fixture([
    [draft()],
    [draft({ proposal_id: "p2", title: "Họp lại team vào thứ 6", start: "2026-11-13T14:00:00+07:00", end: "2026-11-13T15:00:00+07:00" })],
    [draft({ proposal_id: "p3" })],
  ]);
  f.say("s1", "thứ 6 họp lại nhé");
  const first = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.equal(first.ok, true);
  const [card] = [...f.saved.values()];
  assert.equal(card.status, "pending");
  assert.equal(card.conflicts.length, 1);
  assert.equal(card.proposal.proposal_id, card.id);

  const second = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.deepEqual(second.run.updatedIds, [card.id]);
  assert.equal(f.saved.size, 1);
  assert.equal(f.saved.get(card.id).version, 2);
  assert.equal(f.saved.get(card.id).conflicts.length, 0);

  await f.analyzer.decide("m1", card.id, "dismissed", "host@x.com");
  const third = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.deepEqual(third.run.newIds, []);
  assert.equal(f.saved.get(card.id).status, "dismissed");
  assert.equal(f.emitted.filter((e) => e.event === "live:proposals").length, 2);
});

test("failed run keeps pending segments and reports error status", async () => {
  const f = fixture([new Error("Gemini quota")]);
  f.say("s1", "xin chào");
  const result = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.equal(result.ok, false);
  const snap = await f.analyzer.snapshot("m1");
  assert.equal(snap.status.state, "error");
  assert.equal(snap.status.pendingSegments, 1);
  assert.equal(f.runs[0].status, "failed");
});

test("auto run waits for the interval and respects pause", async () => {
  const f = fixture([[]]);
  f.say("s1", "một");
  let { status } = await f.analyzer.snapshot("m1");
  assert.equal(Date.parse(status.nextRunAt), 1_000_000 + 60_000);
  status = f.analyzer.updateSettings("m1", { auto: false }).status;
  assert.equal(status.state, "paused");
  assert.equal(status.nextRunAt, null);
  assert.equal(f.analyzer.updateSettings("m1", { intervalMs: 45_000 }).ok, false);
  f.analyzer.dispose("m1");
});

function fakeSocket(email, room) {
  const handlers = new Map();
  return {
    data: { meetingRoom: room, meetingName: email },
    rooms: new Set(room ? [room] : []),
    on: (event, fn) => handlers.set(event, fn),
    call: (event, req) => new Promise((resolve) => handlers.get(event)(req, resolve)),
  };
}

test("socket handlers enforce room membership and host-only actions", async () => {
  const f = fixture([]);
  const deps = { loadMeeting: async () => ({ owner: { emailId: "host@x.com" } }), verifyApplied: async () => null };
  const guest = fakeSocket("guest@x.com", "meeting:m1");
  registerLiveHandlers(guest, f.analyzer, deps);
  assert.equal((await guest.call("live:sync", { meetingId: "m1" })).ok, false);
  assert.equal((await guest.call("live:analyze-now", { meetingId: "m1" })).ok, false);

  const outsider = fakeSocket("host@x.com", "meeting:other");
  registerLiveHandlers(outsider, f.analyzer, deps);
  assert.equal((await outsider.call("live:sync", { meetingId: "m1" })).ok, false);

  const host = fakeSocket("host@x.com", "meeting:m1");
  registerLiveHandlers(host, f.analyzer, deps);
  assert.equal((await host.call("live:settings", { meetingId: "m1", intervalMs: 30000 })).ok, true);
  const applied = await host.call("live:applied", { meetingId: "m1", id: "live-x" });
  assert.equal(applied.ok, false);
  f.analyzer.dispose("m1");
});

test("POST /actions/proposals/apply with sourceMeetingId is host-only", async () => {
  const { default: express } = await import("express");
  const { once } = await import("node:events");
  const { actionsRouter } = await import("../actions/routes.js");
  const rows = () => {
    const data = new Map();
    const hit = (row, q = {}) => Object.entries(q).every(([k, v]) =>
      Array.isArray(row[k]) ? row[k].includes(v) : row[k] === v);
    return async () => ({
      insertOne: async (r) => data.set(r.id, { ...r }),
      findOne: async (q) => [...data.values()].find((r) => hit(r, q)) || null,
      updateOne: async () => {},
      find: (q = {}) => ({ sort() { return this; }, limit() { return this; },
        async toArray() { return [...data.values()].filter((r) => hit(r, q)); } }),
    });
  };
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.use("/actions", actionsRouter({
    tasksCollection: rows(), eventsCollection: rows(), runsCollection: rows(), projectRoot: process.cwd(),
    loadMeeting: async (id) => (id === "m1" ? { owner: { emailId: "host@x.com" }, participants: ["host@x.com", "guest@x.com"] } : null),
    runTranscriptJob: async () => ({}),
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const post = (user, body) => fetch(`http://127.0.0.1:${server.address().port}/actions/proposals/apply`, {
    method: "POST", headers: { "content-type": "application/json", "x-user": user },
    body: JSON.stringify({ proposalId: "live-1", operation: "create_task", title: "Gửi báo cáo", sourceMeetingId: "m1", ...body }),
  });
  try {
    assert.equal((await post("guest@x.com")).status, 403);
    assert.equal((await post("host@x.com", { sourceMeetingId: "missing" })).status, 404);
    const ok = await post("host@x.com");
    assert.equal(ok.status, 201);
  } finally {
    server.close();
  }
});

test("REST /live routes: only privileged readers, only host decides, applied is verified", async () => {
  const { default: express } = await import("express");
  const { once } = await import("node:events");
  const { liveRouter } = await import("../live/routes.js");
  const f = fixture([[draft()]]);
  f.say("s1", "thứ 6 họp lại");
  await f.analyzer.analyzeNow("m1", "host@x.com");
  const [card] = [...f.saved.values()];
  let applied = null;
  const app = express();
  app.use(express.json());
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  app.use("/live", liveRouter({
    analyzer: f.analyzer,
    loadMeeting: async (id) => (id === "m1" ? { owner: { emailId: "host@x.com" }, participants: ["host@x.com", "guest@x.com"] } : null),
    verifyApplied: async () => applied,
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/live/meetings/m1/proposals`;
  const req = (user, path = "", body) => fetch(`${base}${path}`, body
    ? { method: "POST", headers: { "content-type": "application/json", "x-user": user }, body: JSON.stringify(body) }
    : { headers: { "x-user": user } });
  try {
    const guestRead = await req("guest@x.com");
    assert.equal(guestRead.status, 403);
    assert.equal((await (await req('host@x.com')).json()).cards.length, 1);
    assert.equal((await req("stranger@x.com")).status, 403);
    const decision = `/${card.id}/decision`;
    assert.equal((await req("guest@x.com", decision, { status: "dismissed" })).status, 403);
    assert.equal((await req("host@x.com", decision, { status: "applied" })).status, 409);
    applied = { kind: "event", id: "ev-1" };
    const ok = await req("host@x.com", decision, { status: "applied" });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).appliedItemId, "ev-1");
  } finally {
    server.close();
    f.analyzer.dispose("m1");
  }
});
