import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createMemoryCollection } from "../config/memoryCollection.js";
import { findMatchingCard, normalizeTitle, sameIntent } from "../live/dedupe.js";
import { createLiveAnalyzer } from "../live/analyzer.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";
import { createLiveStore } from "../live/store.js";
import { createMlSnapshotConsumer } from "../multitrack/mlConsumer.js";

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

test("delivery title paraphrases match when the owner and transcript evidence agree", () => {
  const task = { operation: "create_task", title: "Send demo report", owner: "Linh",
    source_refs: [{ segment_id: "s1" }] };
  assert.ok(sameIntent(task, { ...task, title: "Submit demo report" }));
  assert.ok(!sameIntent(task, { ...task, title: "Submit QA report" }));
  assert.ok(!sameIntent(task, { ...task, title: "Submit demo report", source_refs: [{ segment_id: "s2" }] }));
});

test("run history drops old summary text after saving a replacement and retains run metadata", async () => {
  const runs = createMemoryCollection("live-summary-retention");
  const store = createLiveStore({ runsCollection: async () => runs });
  const run = (id, minute, summary, extra = {}) => ({
    id, meetingId: "m1", startedAt: `2026-11-27T02:0${minute}:00Z`, status: "ok", summary, ...extra,
  });
  await runs.insertMany([
    run("first", 1, "First", { newIds: ["p1"] }),
    run("second", 2, "Second"),
    run("other", 1, "Other room", { meetingId: "m2" }),
  ]);
  assert.deepEqual((await store.listRuns("m1")).map(({ summary }) => summary), ["Second", undefined]);
  await store.saveRun(run("failed", 5, "Incomplete text", { status: "failed", error: "Timeout" }));
  assert.equal((await runs.findOne({ id: "second" })).summary, "Second");

  await store.saveRun(run("latest", 4, "Latest"));
  await store.saveRun(run("late", 3, "Late result"));
  const history = await store.listRuns("m1");
  assert.deepEqual(history.map(({ id }) => id), ["failed", "latest", "late", "second", "first"]);
  assert.deepEqual(history.at(-1).newIds, ["p1"]);
  assert.equal(history[0].error, "Timeout");
  const savedSummaries = await runs.find({ meetingId: "m1", summary: { $exists: true } }).toArray();
  assert.deepEqual(savedSummaries.map(({ id, summary }) => [id, summary]), [["latest", "Latest"]]);
  assert.equal((await runs.findOne({ id: "other" })).summary, "Other room");
});

function fixture(results, options = {}) {
  const emitted = [];
  const saved = new Map();
  const runs = [];
  const jobs = [];
  let onRun;
  let clock = 1_000_000;
  const io = { to: (room) => ({ emit: (event, payload) => {
    emitted.push({ room, event, payload });
    if (event === "live:run" && onRun) {
      onRun(payload);
      onRun = null;
    }
  } }) };
  const analyzer = createLiveAnalyzer({
    io,
    store: {
      loadCards: async () => [],
      saveCard: async (c) => saved.set(c.id, structuredClone(c)),
      saveRun: async (r) => runs.push(r),
      listRuns: async () => runs,
    },
    runJob: async (payload) => {
      jobs.push(payload);
      const next = await results.shift();
      if (next instanceof Error) throw next;
      if (next && !Array.isArray(next)) return next;
      return { proposal_batch: { summary: "ok", result: "proposals", proposals: next } };
    },
    loadMeeting: async () => ({ owner: { emailId: "host@x.com" } }),
    loadContext: async () => ({ events: [{ id: "e1", title: "Busy", start: "2026-11-13T09:30:00+07:00", end: "2026-11-13T11:00:00+07:00" }] }),
    findOverlaps: (events, s, e) => events.filter((ev) => Date.parse(ev.start) < Date.parse(e) && Date.parse(s) < Date.parse(ev.end)),
    tickMs: 1e9,
    now: () => clock,
    roomSize: () => 1,
    ...options,
  });
  const say = (id, text, fields = {}, meetingId = "m1") => analyzer.onTranscript(meetingId, {
    segment: { segment_id: id, revision: 1, start_ms: 0, end_ms: 10, speaker_id: null, text, is_final: true, ...fields },
  });
  return {
    analyzer, emitted, saved, runs, jobs, say, tick: (ms) => { clock += ms; },
    nextRun: () => new Promise((resolve) => { onRun = resolve; }),
  };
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

  f.say("s2", "Dời cuộc họp sang 14 giờ.", { start_ms: 20, end_ms: 30 });
  const second = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.deepEqual(second.run.updatedIds, [card.id]);
  assert.equal(f.saved.size, 1);
  assert.equal(f.saved.get(card.id).version, 2);
  assert.equal(f.saved.get(card.id).conflicts.length, 0);

  await f.analyzer.decide("m1", card.id, "dismissed", "host@x.com");
  f.say("s3", "Xác nhận lịch họp thứ Sáu.", { start_ms: 40, end_ms: 50 });
  const third = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.deepEqual(third.run.newIds, []);
  assert.equal(f.saved.get(card.id).status, "dismissed");
  assert.equal(f.emitted.filter((e) => e.event === "live:proposals").length, 2);
  assert.deepEqual(f.jobs.map(job => job.segments.map(segment => segment.segment_id)), [["s1"], ["s2"], ["s3"]]);
  assert.deepEqual(f.jobs[1].contextSegments, [{ text: "thứ 6 họp lại nhé", speaker_id: null }]);
  assert.match((await f.analyzer.analyzeNow("m1", "host@x.com")).message, /No new transcript/);
  assert.equal(f.jobs.length, 3);
});

test("a local input limit shrinks the batch without losing edits or unprocessed segments", async () => {
  const budget = { assistant_status: "failed", assistant_error_code: "input_budget_exceeded" };
  const f = fixture([[], budget, budget, [], []]);
  f.say("earlier", "Quân phụ trách bản in.", { start_ms: 0, end_ms: 10 });
  await f.analyzer.analyzeNow("m1", "host@x.com");
  for (let i = 1; i <= 4; i++) {
    f.say("new" + i, "Tiến độ " + i, { start_ms: i * 500, end_ms: i * 500 + 10 });
  }
  const first = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.equal(first.run.segmentCount, 2);
  assert.equal(f.jobs[1].contextSegments.length, 1);
  assert.deepEqual(f.jobs.slice(1, 4).map(job => [
    job.segments.map(segment => segment.segment_id), job.contextSegments.length,
  ]), [
    [["new1", "new2", "new3", "new4"], 1],
    [["new1", "new2", "new3", "new4"], 0],
    [["new1", "new2"], 0],
  ]);
  f.say("new2", "Tiến độ đã sửa", { revision: 2, start_ms: 1000, end_ms: 1010 });
  const second = await f.analyzer.analyzeNow("m1", "host@x.com");
  assert.equal(second.ok, true);
  assert.deepEqual(f.jobs.at(-1).segments.map(segment => [segment.segment_id, segment.revision]), [
    ["new3", 1], ["new4", 1], ["new2", 2],
  ]);
  assert.equal((await f.analyzer.snapshot("m1")).status.pendingSegments, 0);
  f.analyzer.dispose("m1");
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

test("worker provider failures reach the room status without emitting proposals", async () => {
  const errors = [
    "Gemini API key lacks permission for this project or model.",
    "Configured Gemini model is unavailable.",
    "Gemini API quota exceeded or rate-limited.",
    "Gemini service returned HTTP 503.",
    "Unable to reach Gemini API or the request timed out.",
  ];
  const f = fixture(errors.map((assistant_error) => ({ assistant_status: "failed", assistant_error })));
  f.say("s1", "Gửi báo cáo vào thứ Sáu.");
  for (const message of errors) {
    const result = await f.analyzer.analyzeNow("m1", "host@x.com");
    assert.equal(result.ok, false);
    assert.equal(result.run.error, message);
    const { status, cards } = await f.analyzer.snapshot("m1");
    assert.equal(status.lastError, message);
    assert.equal(status.pendingSegments, 1);
    assert.deepEqual(cards, []);
  }
  assert.ok(f.emitted.every(({ event }) => event !== "live:proposals"));
  f.analyzer.dispose("m1");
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

test("a finalized voice phrase starts one immediate room-local run", async () => {
  const f = fixture([[], []]);
  f.say("s1", "Trợ lý, phân tích ngay", { is_final: false });
  f.say("s2", "Đừng nói trợ lý phân tích ngay.");
  f.say("s3", "Trợ lý, phân tích ngày mai.");
  f.analyzer.updateSettings("m1", { auto: false });
  f.say("s4", "Trợ lý, phân tích ngay.");
  assert.equal(f.jobs.length, 0);

  f.analyzer.updateSettings("m1", { auto: true });
  const first = f.nextRun();
  f.say("command", "TRỢ LÝ! Phân tích ngay. Kiểm tra lịch họp.");
  assert.equal((await first).trigger, "phrase");
  assert.equal(f.jobs[0].analysisMode, "live");
  assert.ok(!f.jobs[0].segments.some((segment) => segment.segment_id === "s1"));
  f.say("command", "Trợ lý, phân tích ngay.");
  f.say("command", "Trợ lý, phân tích ngay nhé.", { revision: 2 });
  assert.equal(f.jobs.length, 1);

  const otherRoom = f.nextRun();
  f.say("command", "Tro ly, phan tich ngay!", {}, "m2");
  assert.equal((await otherRoom).meetingId, "m2");
  assert.deepEqual(f.emitted.filter(({ event }) => event === "live:run").map(({ room }) => room),
    ["protected:meeting:m1", "protected:meeting:m2"]);
  f.analyzer.dispose("m1");
  f.analyzer.dispose("m2");
});

test("phrases arriving during a run are coalesced into one subsequent run", async () => {
  let finish;
  const f = fixture([new Promise((resolve) => { finish = resolve; }), []]);
  f.say("s1", "Cập nhật tiến độ.");
  const manual = f.analyzer.analyzeNow("m1", "host@x.com");
  f.say("s2", "Trợ lý phân tích ngay.");
  f.say("s3", "Trợ lý phân tích ngay.");
  await new Promise(setImmediate);
  assert.equal(f.jobs.length, 1);
  finish([]);
  await manual;
  const second = await f.nextRun();
  assert.equal(second.trigger, "phrase");
  assert.deepEqual(f.jobs[1].segments.map((segment) => segment.segment_id), ["s2", "s3"]);
  f.analyzer.dispose("m1");
});

test("a finalized assignment advances live Analyze before the normal interval", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture([[draft({ operation: "create_task", title: "Nộp bài cho thầy", owner: "Quân" })]], { tickMs: 1000 });
  t.after(() => f.analyzer.dispose("m1"));
  f.say("hello", "Rồi mọi người thấy giao diện chưa?");
  f.say("assignment", "Quân ngày mai sẽ nộp bài cho thầy.");
  f.say("demo", "Thành ngày mai sẽ phải quay xong video demo.");
  f.tick(3000);
  t.mock.timers.tick(1000);
  assert.equal(f.jobs.length, 0);
  const finished = f.nextRun();
  f.tick(1000);
  t.mock.timers.tick(1000);
  const run = await finished;
  assert.equal(run.trigger, "auto");
  assert.equal(run.latency.pendingAtStart, 3);
  assert.equal(f.jobs[0].segments.length, 3);
  assert.equal(run.newIds.length, 1);
});

test("automatic router selects non, fast and deep and sees only captured context", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const inputs = [];
  const decisions = ["non", "fast", "deep"];
  const f = fixture([[], [], []], {
    profile: "deep", tickMs: 1000,
    router: (input) => {
      inputs.push(input);
      return decisions.shift();
    },
  });
  f.say("prior", "Ngữ cảnh đã biết", { start_ms: 1 });
  await f.analyzer.analyzeNow("m1", "host@x.com");
  for (const [index, expected] of ["non", "fast", "deep"].entries()) {
    f.say(`new-${index}`, `Đoạn mới ${index}`, { start_ms: 10 + index });
    const next = f.nextRun();
    f.tick(60000);
    t.mock.timers.tick(1000);
    const run = await next;
    assert.equal(run.routerDecision, expected);
    assert.equal(run.profile, expected === "non" ? null : expected);
    assert.equal(run.status, expected === "non" ? "skipped" : "ok");
    assert.equal(f.jobs.length, expected === "non" ? 1 : index + 1);
    assert.equal(inputs[index].text, `Đoạn mới ${index}`);
    assert.match(inputs[index].context, /Ngữ cảnh đã biết/);
  }
  assert.deepEqual(f.jobs.map((job) => job.profile), ["deep", "fast", "deep"]);
  f.analyzer.dispose("m1");
});

test("automatic router fallback keeps new revisions arriving while it decides", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const results = [
    () => { throw new Error("private router detail"); },
    () => "unsupported",
    () => new Promise(() => {}),
  ];
  const f = fixture([[], [], []], {
    profile: "deep", tickMs: 1000, routerTimeoutMs: 10,
    router: () => results.shift()(),
  });
  f.say("latest", "Bản đầu", { start_ms: 1 });
  for (const [index, failure] of ["error", "invalid_decision", "timeout"].entries()) {
    const next = f.nextRun();
    f.tick(60000);
    t.mock.timers.tick(1000);
    f.say("latest", `Bản mới ${index}`, { revision: index + 2, start_ms: 1 });
    const run = await next;
    assert.equal(run.routerFallback, failure);
    assert.equal(run.profile, "deep");
    assert.equal(run.status, "ok");
    assert.equal((await f.analyzer.snapshot("m1")).status.pendingSegments, 1);
    assert.equal(f.jobs[index].segments[0].revision, index + 1);
  }
  f.analyzer.dispose("m1");
});

test("multi-track router non consumes only the routed revisions across snapshot refresh and restart", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE events(id INTEGER PRIMARY KEY);
    CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE snapshots(identity TEXT, k TEXT, response TEXT);
    CREATE TABLE exchanges(exchange_id TEXT, payload_sha256 TEXT, delivery_status TEXT);
  `);
  const capture = { phase: "ACTIVE", tracks: [{ track_id: "track-1", bytes: 1 }] };
  const segment = {
    segment_id: "track-1:1", revision: 1, status: "FINAL", text: "Bản đầu",
    clock_status: "VALIDATED_RELATIVE", start_ms: 100, end_ms: 200,
  };
  let resetClock = false;
  const freshConsumer = () => createMlSnapshotConsumer({
    store: { load: () => capture },
    streaming: { journal: () => ({ db, mark: () => null }) },
    liveDemo: {
      async pullMlSnapshot(_id, query, service) {
        if (resetClock && query.since_cursor) {
          throw Object.assign(new Error("Clock revision changed"), { status: 409 });
        }
        const cursor = String(segment.revision);
        const snapshot = {
          status: "COMPLETE",
          segments: query.since_cursor === cursor || (!query.since_cursor && segment.disposition === "RETRACTED")
            ? [] : [{ ...segment }],
          next_cursor: cursor,
        };
        db.prepare("INSERT INTO snapshots VALUES (?, ?, ?)").run(service.identity, query.request_id, JSON.stringify(snapshot));
        return { request_id: query.request_id, exchange_id: query.request_id, snapshot };
      },
      confirmMlReceipt: () => assert.fail("Skipped runs must not confirm delivery to the proposal analyzer"),
    },
  });
  const inputs = [];
  const routingSecondRevision = Promise.withResolvers();
  const secondDecision = Promise.withResolvers();
  const f = fixture([], {
    tickMs: 1000,
    router: ({ text }) => {
      inputs.push(text);
      if (text === "Bản hai") {
        routingSecondRevision.resolve();
        return secondDecision.promise;
      }
      return "non";
    },
  });
  t.after(() => {
    f.analyzer.dispose("m1");
    db.close();
  });
  let consumer = freshConsumer();
  f.analyzer.setMlConsumer(consumer);
  const tick = () => {
    f.tick(60000);
    t.mock.timers.tick(1000);
  };
  const publishRevision = async (revision, text) => {
    Object.assign(segment, { revision, text });
    db.prepare("INSERT INTO events VALUES (?)").run(revision);
    return consumer.poll("m1");
  };

  await publishRevision(1, "Bản đầu");
  const firstRun = f.nextRun();
  tick();
  assert.equal((await firstRun).status, "skipped");
  capture.tracks[0].bytes += 1;
  assert.deepEqual((await consumer.poll("m1")).pendingSegmentIds, []);
  tick();
  assert.equal((await f.analyzer.snapshot("m1")).status.pendingSegments, 0);
  assert.deepEqual(inputs, ["Bản đầu"]);

  consumer = freshConsumer();
  f.analyzer.setMlConsumer(consumer);
  assert.deepEqual((await consumer.poll("m1")).pendingSegmentIds, []);
  capture.sync_revision = 1;
  resetClock = true;
  const reset = await consumer.poll("m1");
  assert.equal(reset.clockRevisionResets, 1);
  assert.deepEqual(reset.pendingSegmentIds, []);
  resetClock = false;

  await publishRevision(2, "Bản hai");
  const secondRun = f.nextRun();
  tick();
  await routingSecondRevision.promise;
  await publishRevision(3, "Bản ba");
  secondDecision.resolve("non");
  assert.equal((await secondRun).status, "skipped");
  assert.deepEqual(consumer.getState("m1").pendingSegmentIds, [segment.segment_id]);
  const thirdRun = f.nextRun();
  tick();
  assert.equal((await thirdRun).status, "skipped");
  assert.deepEqual(consumer.getState("m1").pendingSegmentIds, []);
  assert.deepEqual(inputs, ["Bản đầu", "Bản hai", "Bản ba"]);
  assert.equal(f.jobs.length, 0);

  segment.disposition = "RETRACTED";
  assert.deepEqual((await publishRevision(4, "")).retractedRevisions, [[segment.segment_id, 4]]);
  capture.sync_revision = 2;
  resetClock = true;
  assert.deepEqual((await consumer.poll("m1")).retractedRevisions, [[segment.segment_id, 4]]);
  resetClock = false;
  consumer = freshConsumer();
  const restarted = await consumer.poll("m1");
  assert.deepEqual(restarted.retractedRevisions, [[segment.segment_id, 4]]);
  assert.deepEqual(restarted.pendingSegmentIds, []);
});

test("multi-track router requires validated timestamps only for pending segments", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const inputs = [];
  const f = fixture([[], [], []], {
    tickMs: 1000,
    router: (input) => {
      inputs.push(input);
      return "deep";
    },
  });
  t.after(() => f.analyzer.dispose("m1"));

  const mapped = (segment_id, text, start_ms) => ({
    segment_id, text, revision: 1, status: "FINAL",
    clock_status: "VALIDATED_RELATIVE", start_ms, end_ms: start_ms + 100,
  });
  const unmapped = (segment_id, text) => ({
    segment_id, text, revision: 1, status: "FINAL",
    clock_status: "ESTIMATED", start_ms: null, end_ms: null,
  });
  const past = mapped("track1:old", "Ngữ cảnh đã đồng bộ", 0);
  const oldWithoutTime = unmapped("track2:old", "Đoạn cũ thiếu mốc thời gian");
  const next = mapped("track1:next", "Lan gửi báo cáo thứ Sáu", 1000);
  const latest = mapped("track1:latest", "Minh kiểm tra báo cáo", 2000);
  const newWithoutTime = unmapped("track2:new", "Đoạn mới thiếu mốc thời gian");
  const publish = (segments, unmapped_segments, pending) => {
    f.analyzer.ingestMultiTrackSnapshot("m1", {
      status: "PARTIAL", segments, unmapped_segments,
      pendingSegmentIds: pending.map(({ segment_id }) => segment_id),
    });
  };
  const runAutomatically = () => {
    const run = f.nextRun();
    f.tick(60000);
    t.mock.timers.tick(1000);
    return run;
  };

  publish([past], [oldWithoutTime], [past, oldWithoutTime]);
  assert.equal((await f.analyzer.analyzeNow("m1", "host@x.com")).ok, true);
  publish([past, next], [oldWithoutTime], [next]);
  const routed = await runAutomatically();
  assert.equal(routed.routerDecision, "deep");
  assert.equal(f.jobs[1].profile, "deep");
  assert.deepEqual(inputs, [{ text: next.text, context: past.text, draft_context: "" }]);
  assert.deepEqual(f.jobs[1].unmapped_segments, []);
  assert.deepEqual(f.jobs[1].segments, [next]);
  assert.deepEqual(f.jobs[1].contextSegments, [{ text: past.text, speaker_id: null }]);

  publish([past, next, latest], [oldWithoutTime, newWithoutTime], [latest, newWithoutTime]);
  const fallback = await runAutomatically();
  assert.equal(fallback.routerDecision, null);
  assert.equal(inputs.length, 1);
  assert.equal(f.jobs[2].profile, "fast");
  assert.deepEqual(f.jobs[2].unmapped_segments, [newWithoutTime]);
  assert.deepEqual(f.jobs[2].segments, [latest]);

  const retracted = mapped("track1:retracted", "Đoạn bị thu hồi", 3000);
  publish([past, next, latest, retracted], [oldWithoutTime, newWithoutTime], [retracted]);
  f.analyzer.setMlConsumer({
    isMultiTrack: () => true,
    poll: async () => publish([past, next, latest], [oldWithoutTime, newWithoutTime], []),
  });
  f.tick(60000);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(inputs.length, 1);
  assert.equal(f.jobs.length, 3);
});

test("observe records model output and an unqualified bundle cannot control automatic calls", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const mode of ["observe", "active", "off"]) {
    let predictions = 0;
    const f = fixture([[], []], {
      tickMs: 1000, routerMode: mode,
      router: () => {
        predictions += 1;
        return { decision: "non", version: "33caa26b6135", qualified: false };
      },
    });
    f.say("manual", "Nội dung cho lượt thủ công");
    await f.analyzer.analyzeNow("m1", "host@x.com");
    assert.equal(predictions, 0);
    f.say("auto", "Nội dung cho lượt định kỳ", { start_ms: 10 });
    const next = f.nextRun();
    f.tick(60000);
    t.mock.timers.tick(1000);
    const run = await next;
    assert.equal(f.jobs.length, 2);
    assert.equal(run.profile, "fast");
    assert.equal(predictions, mode === "off" ? 0 : 1);
    assert.equal(run.routerDecision, mode === "off" ? null : "non");
    assert.equal(run.routerVersion, mode === "off" ? null : "33caa26b6135");
    assert.equal(run.routerFallback, mode === "active" ? "unqualified" : null);
    assert.equal(run.routerMode, mode === "off" ? "off" : "observe");
    f.analyzer.dispose("m1");
  }
});

test("analysis stores advisory items independently of approvable proposal cards", async () => {
  const suggestion = { segment_id: "s1", runbook_id: "gemini-model-access", next_step: "Check the profile model." };
  const f = fixture([{
    proposal_batch: { summary: "Deployment issue", result: "no_change", proposals: [] },
    technical_suggestions: [suggestion],
  }]);
  f.say("s1", "Gemini báo lỗi 404.");
  await f.analyzer.analyzeNow("m1", "host@x.com");
  const snapshot = await f.analyzer.snapshot("m1");
  assert.deepEqual(snapshot.runs[0].technicalSuggestions, [suggestion]);
  assert.deepEqual(snapshot.cards, []);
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
