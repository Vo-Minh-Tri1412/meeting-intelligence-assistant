import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { createLiveAnalyzer } from "../live/analyzer.js";
import { createInferenceQueue } from "../live/inferenceQueue.js";
import { workspaceVisuals, resolveVisual } from "../live/visuals.js";
import { createMeetingInsights, FINAL_RECAP_POLICY_VERSION } from "../live/insights.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";
import { collectVoiceRequests } from "../live/voiceRequest.js";

const speaker = { track_id: "mic-a", sample_rate: 1000 };
const otherSpeaker = { track_id: "mic-b", sample_rate: 1000 };
const final = (key, text, start, end) => ({ key, status: "FINAL", text, source_sample_start: start, source_sample_end: end });
const commit = (rows, finalized, track = speaker, eof = false) => ({ track, result: { rows, finalized }, eof });
const segment = (id, text, start_ms = 0, revision = 1) => ({ id, text, start_ms, end_ms: start_ms + 900, revision });

test("a full request survives ASR breaks across several segments and waits for processed silence", () => {
  let state = collectVoiceRequests(null, commit([final("wake-a", "TRỢ LÝ", 10, 600)], 600));
  assert.equal(state.requests.length, 0);
  state = collectVoiceRequests(state.current, commit([
    final("wake-b", "ơi, hãy phân tích", 650, 1900),
    final("question-a", "xem nên làm phụ đề", 2200, 4000),
  ], 5200));
  assert.equal(state.requests.length, 0);
  state = collectVoiceRequests(state.current, commit([final("question-b", "hay hỏi đáp trước?", 5300, 6800)], 8799));
  assert.equal(state.requests.length, 0);
  state = collectVoiceRequests(state.current, commit([], 8800));
  assert.deepEqual(state.requests, [{
    id: "mic-a:wake-a", question: "hãy phân tích xem nên làm phụ đề hay hỏi đáp trước?",
    segmentIds: ["mic-a:wake-a", "mic-a:wake-b", "mic-a:question-a", "mic-a:question-b"],
  }]);
});

test("wake-only turns ask for clarification, and explicit direct requests retain the recognized sentence", () => {
  const rows = [
    final("ordinary", "Bạn bảo hãy gợi ý cho tôi lúc nào?", 0, 500),
    { ...final("interim", "Trợ lý ơi, phân tích giúp", 700, 900), status: "PARTIAL" },
    final("wake", "Trợ lý ơi!", 1000, 1400),
    final("direct", "Hãy gợi ý cho tôi cách kiểm tra phụ đề.", 3400, 4500),
  ];
  const { requests } = collectVoiceRequests(null, commit(rows, 4500, speaker, true));
  assert.deepEqual(requests.map((request) => request.question), ["", "Hãy gợi ý cho tôi cách kiểm tra phụ đề."]);
  assert.deepEqual(collectVoiceRequests(null, commit([final("bare", "Hãy gợi ý cho tôi.", 0, 890)], 3000)).requests[0].question, "");
});

test("spoken requests accept the Vietnamese wake phrases used in calls", () => {
  const rows = [
    final("ai", "Alo, AI AI ơi, nãy giờ tụi tôi nói gì vậy?", 0, 1000),
    final("assistant", "Trợ lý hãy cho tôi biết những gì vừa nói", 3500, 5000),
  ];
  const result = collectVoiceRequests(null, commit(rows, 7500));
  assert.deepEqual(result.requests.map(({ question }) => question), [
    "nãy giờ tụi tôi nói gì vậy?", "hãy cho tôi biết những gì vừa nói",
  ]);
});

test("an audio gap caps recorded coverage without holding later voice requests open", () => {
  const started = collectVoiceRequests(null, commit([final("before", "Trợ lý ơi, phân tích", 400, 1400)], 1450));
  const afterGap = collectVoiceRequests(started.current, {
    ...commit([
      final("remainder-before-gap", "phần vừa bàn", 1450, 1740),
      final("ordinary", "phần nói sau khi mất tín hiệu", 2100, 2900),
      final("after", "Trợ lý ơi, hãy so sánh hai phương án.", 6000, 7500),
    ], 1750),
    gapStart: 2000, speechFinalizedThrough: 9500,
  });
  assert.deepEqual(afterGap.requests.map(({ question }) => question), ["hãy so sánh hai phương án."]);
  assert.equal(afterGap.current, null);
});

function fixture(t, options = {}) {
  let time = 0;
  let active = true;
  let segments = [];
  let run;
  const saved = {};
  const events = [];
  const calls = [];
  const insight = createMeetingInsights({
    now: () => time,
    tickMs: 60_000,
    report() {},
    store: { load: async () => structuredClone(saved), save: async (_, field, value) => { saved[field] = structuredClone(value); } },
    isActive: () => active,
    isOpen: () => true,
    readTranscript: () => ({
      segments, partial: false, approximateTime: false, firstSpeechAt: 0,
      coveredThroughMs: segments.at(-1)?.end_ms || 0,
    }),
    loadContext: async () => ({ meeting: { purpose: "Chọn tính năng cho dự án" }, project: { name: "Demo" }, projectId: "p1" }),
    canReadProject: async (_, email) => email !== "guest-without-project@example.test",
    emit: async (id, event, payload, projectId) => { events.push({ id, event, payload, projectId }); },
    async runJob(payload) {
      calls.push(payload);
      if (run) return run(payload);
      if (payload.analysisMode === "project_advice") return {
        status: "completed", output: { kind: "answer", answer: "Nên kiểm thử phụ đề trước.", directions: [] },
      };
      return { status: "completed", output: {
        topics: [
          ...(payload.previousRecap?.topics ?? []),
          ...payload.segments.map(({ id, text }) => ({ title: text, summary: text, source_ids: [id, "invented"] })),
        ], current_topic: payload.segments.at(-1)?.text ?? null,
      } };
    },
    ...options,
  });
  t.after(() => insight.close());
  insight.open("m1");
  return {
    insight, events, calls, saved,
    setSegments: (value) => { segments = value; },
    setRun: (value) => { run = value; },
    setActive: (value) => { active = value; },
    tick: async (at) => { time = at; insight.tick(); await settled(); },
  };
}

test("project advice returns while recap and proposal analysis are still running", async (t) => {
  const recap = Promise.withResolvers();
  const proposals = Promise.withResolvers();
  const started = [];
  const background = segment("background", "Lan sẽ gửi báo cáo thứ Sáu.");
  const runJob = createInferenceQueue(({ analysisMode }) => {
    started.push(analysisMode);
    if (analysisMode === "live_recap") return recap.promise;
    if (analysisMode === "live") return proposals.promise;
    return { status: "completed", output: { kind: "answer", answer: "Nên rà soát báo cáo trước.", directions: [] } };
  });
  const f = fixture(t, { runJob });
  const analyzer = createLiveAnalyzer({
    io: { to: () => ({ emit() {} }) },
    store: { loadCards: async () => [], saveRun: async () => {} },
    runJob,
    loadMeeting: async () => null,
    loadContext: async () => ({}),
    autoByDefault: false,
  });
  t.after(() => analyzer.dispose("m1"));
  f.setSegments([background]);
  analyzer.ingestMultiTrackSnapshot("m1", {
    segments: [{ ...background, segment_id: background.id, status: "FINAL", clock_status: "VALIDATED_RELATIVE" }],
    pendingSegmentIds: [background.id],
  });
  const proposalRun = analyzer.analyzeNow("m1", "host@example.test");
  try {
    await settled();
    await f.tick(0);
    f.insight.onCommitted("m1", commit([final("advice", "Trợ lý ơi, bước tiếp theo nên làm gì?", 1000, 1800)], 4000));
    await settled();

    assert.deepEqual(started, ["live", "live_recap", "project_advice"]);
    const snapshot = await f.insight.snapshot("m1", "host@example.test");
    assert.equal(snapshot.advice.status, "answer");
    assert.equal(snapshot.recap, null);
  } finally {
    recap.resolve({ status: "completed", output: { topics: [], current_topic: null } });
    proposals.resolve({ proposal_batch: { result: "no_change", proposals: [] } });
    await proposalRun;
    await settled();
  }
  assert.equal((await proposalRun).ok, true);
});

test("a late join gets the last saved recap immediately, with groundwork from all discussion segments", async (t) => {
  const f = fixture(t);
  const early = segment("intro", "Thảo luận lý do phụ đề bị trễ");
  const later = segment("options", "So sánh hiện ngay và chờ câu hoàn chỉnh", 60_000);
  f.setSegments([early]);
  await f.tick(1000);
  f.setSegments([early, later]);
  await f.tick(61_000);
  assert.deepEqual(f.calls[1].segments, [later]);
  assert.equal(f.calls[1].previousRecap.topics[0].title, early.text);
  f.setActive(false);
  await f.tick(120_000);
  const result = await f.insight.snapshot("m1", "member@example.test");
  assert.equal(result.lateJoin, true);
  assert.equal(result.recap.coveredThroughMs, later.end_ms);
  assert.deepEqual(result.recap.topics.map(({ title }) => title), [early.text, later.text]);
  assert.deepEqual(result.recap.topics[0].sources, [{ id: "intro", startMs: 0 }]);
  assert.equal(result.recap.inputs, undefined);
  assert.equal(f.calls.length, 2);
});

test("a recap failure retains the checkpoint and a source correction rebuilds from fresh text", async (t) => {
  const f = fixture(t);
  f.setSegments([segment("day", "Thứ Sáu")]);
  await f.tick(0);
  f.setSegments([segment("day", "Thứ Bảy", 0, 2)]);
  f.setRun(() => ({ status: "failed" }));
  await f.tick(60_000);
  assert.equal((await f.insight.snapshot("m1")).recap.topics[0].title, "Thứ Sáu");
  f.setRun(null);
  await f.tick(120_000);
  const recap = (await f.insight.snapshot("m1")).recap;
  assert.equal(recap.version, 2);
  assert.deepEqual(recap.topics.map(({ title }) => title), ["Thứ Bảy"]);
  assert.equal(f.calls[2].previousRecap, null);
});

test("the final review scans every batch without using the in-meeting summary", async (t) => {
  const first = segment("final:early", "Nội dung đầu cuộc họp. ".repeat(300));
  const last = segment("final:late", "Quyết định ở cuối cuộc họp. ".repeat(250), 60_000);
  const f = fixture(t, {
    readFinalTranscript: async () => ({ segments: [first, last], partial: false, outputLanguage: "vi" }),
  });
  const live = segment("live:early", "Thảo luận ban đầu.");
  f.setSegments([live]);
  await f.tick(0);
  f.setActive(false);
  f.setRun(({ segments, previousRecap }) => ({ status: "completed", output: { topics: [
    ...(previousRecap?.topics || []),
    { title: segments[0].id, summary: "Confirmed", source_ids: [segments[0].id] },
  ] } }));

  await Promise.all([f.insight.finalizeRecap("m1", "job1"), f.insight.finalizeRecap("m1", "job1")]);
  await f.insight.finalizeRecap("m1", "job1");
  const calls = f.calls.filter(({ analysisMode }) => analysisMode === "final_recap");
  assert.deepEqual(calls.map(({ segments }) => segments), [[first], [last]]);
  assert.equal(calls[0].liveRecap, undefined);
  assert.equal(calls[0].previousRecap, null);
  assert.deepEqual(calls[1].previousRecap.topics[0].source_ids, [first.id]);
  assert.deepEqual(f.saved.finalRecap.recap.topics.map(({ title }) => title), [first.id, last.id]);
  assert.equal(f.saved.recap.topics[0].title, live.text);
});

test("a failed final review preserves the separate live recap and records the outcome for the ASR job", async (t) => {
  const source = segment("final:one", "Disputed deadline");
  const f = fixture(t, { readFinalTranscript: async () => ({ segments: [source], partial: true }) });
  f.setSegments([segment("live:one", "Live recap")]);
  await f.tick(0);
  f.setRun(() => ({ status: "failed" }));
  await f.insight.finalizeRecap("m1", "job1");
  assert.deepEqual(f.saved.finalRecap, { jobId: "job1", policyVersion: FINAL_RECAP_POLICY_VERSION, status: "failed" });
  assert.equal(f.saved.recap.topics[0].summary, "Live recap");
});

test("a corrected segment invalidates an in-flight recap before publishing", async (t) => {
  const f = fixture(t);
  f.setSegments([segment("day", "Thứ Sáu")]);
  let finish;
  f.setRun(() => new Promise((resolve) => { finish = resolve; }));
  await f.tick(0);
  f.setSegments([segment("day", "Thứ Bảy", 0, 2)]);
  finish({ status: "completed", output: { topics: [{ title: "Old", summary: "Thứ Sáu", source_ids: ["day"] }] } });
  await settled();
  assert.equal(f.events.length, 0);
  assert.equal((await f.insight.snapshot("m1")).recap, null);
});

test("two microphones stay separate and the complete advice prompt is submitted exactly once", async (t) => {
  const f = fixture(t);
  f.setSegments([
    segment("background", "Nhóm đang bàn độ trễ của phụ đề"),
    segment("mic-a:a", "Trợ lý ơi, hãy phân tích"),
    segment("mic-a:b", "nên làm phụ đề hay hỏi đáp trước?"),
  ]);
  f.insight.onCommitted("m1", commit([final("a", "Trợ lý ơi, hãy phân tích", 0, 600)], 700));
  f.insight.onCommitted("m1", commit([final("other", "Lời chen ngang", 300, 1000)], 4000, otherSpeaker));
  const end = commit([final("b", "nên làm phụ đề hay hỏi đáp trước?", 750, 1400)], 3400);
  f.insight.onCommitted("m1", end);
  await settled();
  f.insight.onCommitted("m1", commit([
    final("a", "Trợ lý ơi, hãy phân tích", 0, 600), ...end.result.rows,
  ], 3400));
  await settled();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].question, "hãy phân tích nên làm phụ đề hay hỏi đáp trước?");
  assert.deepEqual(f.calls[0].segments.map(({ id }) => id), ["background"]);
  assert.deepEqual(f.events.map(({ payload }) => payload.advice.status), ["processing", "answer"]);
  assert.equal(f.events[1].projectId, "p1");
  assert.equal((await f.insight.snapshot("m1", "member@example.test")).advice.answer, "Nên kiểm thử phụ đề trước.");
  assert.equal((await f.insight.snapshot("m1", "guest-without-project@example.test")).advice, null);

  f.insight.onCommitted("m1", commit([final("wake", "Trợ lý ơi", 6000, 7000)], 9000));
  await settled();
  assert.equal(f.calls.length, 1);
  assert.equal(f.events.at(-1).payload.advice.status, "needs_request");
});

test("a spoken reply uses context from before the question and a recent exchange on the same mic", async (t) => {
  const f = fixture(t);
  f.setSegments([
    segment("earlier", "Tóm tắt hay phân tích lại để tìm việc bị bỏ sót?", 0),
    segment("mic-a:ask", "AI ơi nãy giờ mọi người đang bàn gì?", 1200),
    segment("later", "Đã chuyển sang chuyện khác.", 3000),
  ]);
  f.insight.onCommitted("m1", commit([final("ask", "AI ơi nãy giờ mọi người đang bàn gì?", 1200, 2100)], 4100));
  await settled();
  assert.deepEqual(f.calls[0].segments.map(({ id }) => id), ["earlier"]);
  assert.equal(f.calls[0].previousExchange, undefined);

  f.insight.onCommitted("m1", commit([final("follow", "AI ơi, ý đó có nghĩa gì?", 5000, 6000)], 8000));
  await settled();
  assert.equal(f.calls[1].previousExchange?.question, "nãy giờ mọi người đang bàn gì?");

  f.insight.onCommitted("m1", commit([final("other", "AI ơi, bạn thấy sao?", 100, 1000)], 3000, otherSpeaker));
  await settled();
  assert.equal(f.calls[2].previousExchange, undefined);
});

test("a second finalized voice request is saved while inference is busy and answered once", async (t) => {
  const f = fixture(t);
  let finishFirst;
  f.setRun(() => f.calls.length === 1 ? new Promise((resolve) => { finishFirst = resolve; })
    : { status: "completed", output: { kind: "answer", answer: "Second", directions: [] } });
  const first = commit([final("first", "Trợ lý ơi, câu đầu tiên", 0, 500)], 3000);
  const second = commit([final("second", "Trợ lý ơi, câu thứ hai", 3500, 4000)], 6500);
  f.insight.onCommitted("m1", first);
  await settled();
  f.insight.onCommitted("m1", second);
  f.insight.onCommitted("m1", second);
  await settled();
  assert.deepEqual(f.saved.adviceQueue.pending.map(({ id }) => id), ["mic-a:first", "mic-a:second"]);
  finishFirst({ status: "completed", output: { kind: "answer", answer: "First", directions: [] } });
  await settled();
  assert.deepEqual(f.calls.map(({ question }) => question), ["câu đầu tiên", "câu thứ hai"]);
  assert.equal(f.saved.advice.answer, "Second");
  assert.deepEqual(f.saved.adviceQueue.pending, []);
});

test("a document request uses bounded citations without carrying excerpts into later questions or recaps", async (t) => {
  const searches = [];
  const f = fixture(t, {
    searchDocuments: async (project, question) => {
      searches.push({ project, question });
      return [{
        chunkId: "chapter-1", documentId: "d1", name: "Kế hoạch.pdf",
        kind: "page", start: 3, end: 3, text: "example source excerpt",
      }];
    },
  });
  f.setSegments([segment("ordinary", "Cuộc họp vừa chốt thứ Sáu")]);
  f.setRun((payload) => ({
    status: "completed", output: {
      kind: "answer", answer: "Thứ Sáu.", directions: [],
      source_ids: payload.question.includes("bịa") ? ["invalid"] : ["chapter-1"],
    },
  }));
  const ask = async (key, question) => {
    f.insight.onCommitted("m1", commit([final(key, "Trợ lý ơi, " + question, 0, 900)], 3000));
    await settled();
  };

  const question = "theo tài liệu, khi nào kiểm thử?";
  await ask("first", question);
  assert.deepEqual(searches, [{ project: "p1", question }]);
  assert.equal(f.calls[0].documentEvidence[0].text, "example source excerpt");
  assert.deepEqual(f.saved.advice.citations, [{
    id: "chapter-1", documentId: "d1", name: "Kế hoạch.pdf", kind: "page", start: 3, end: 3, projectId: "p1",
  }]);
  assert.equal(JSON.stringify(f.saved).includes("example source excerpt"), false);
  assert.equal((await f.insight.snapshot("m1", "guest-without-project@example.test")).advice, null);

  await ask("second", "nãy nhóm chốt ngày nào?");
  assert.equal(searches.length, 1);
  assert.equal(Object.hasOwn(f.calls[1], "documentEvidence"), false);
  assert.equal(JSON.stringify(f.calls[1]).includes("example source excerpt"), false);
  assert.equal(Object.hasOwn(f.saved.advice, "citations"), false);

  await ask("third", "theo tài liệu, nguồn bịa ghi gì?");
  assert.equal(f.saved.advice.status, "clarification");
  assert.equal(Object.hasOwn(f.saved.advice, "citations"), false);

  f.setRun(() => ({ status: "completed", output: { topics: [] } }));
  await f.tick(0);
  assert.equal(f.calls.at(-1).analysisMode, "live_recap");
  assert.equal(JSON.stringify(f.calls.at(-1)).includes("example source excerpt"), false);
});

test("an explicit document question in a room without shared project access sends no evidence to the model", async (t) => {
  const f = fixture(t, {
    loadContext: async () => ({}),
    searchDocuments: () => assert.fail("The room has no authorized project context"),
  });
  f.insight.onCommitted("m1", commit([final("doc", "AI ơi, theo tài liệu ai kiểm thử?", 0, 900)], 3000));
  await settled();
  assert.equal(f.calls.length, 0);
  assert.equal(f.saved.advice.status, "clarification");
});

test("insight sync requires an admitted MultiTrack participant and leaves legacy rooms disabled", async () => {
  const member = "member@example.test";
  function attach(room, email, pilotMeeting, captureMode = "MULTITRACK") {
    const handlers = new Map();
    const socket = { data: { meetingRoom: room, meetingName: email, pilotMeeting }, rooms: new Set([room]), on: (event, fn) => handlers.set(event, fn) };
    registerLiveHandlers(socket, {}, {
      loadMeeting: async () => ({ captureMode, participants: [member] }),
      insights: { snapshot: async () => ({ enabled: true, recap: { version: 1 } }) },
    });
    return new Promise((resolve) => handlers.get("live:insights:sync")({ meetingId: "m1" }, resolve));
  }
  assert.equal((await attach("pilot:m1", member, "m1")).recap.version, 1);
  assert.equal((await attach("pilot:m1", "outsider@example.test", "m1")).ok, false);
  assert.equal((await attach("pilot:other", member, "other")).ok, false);
  assert.deepEqual(await attach("meeting:m1", member, null, "LEGACY"), { ok: true, enabled: false });
});

test("visuals use server totals, reject unsupported document numbers, and label examples", () => {
  const datasets = workspaceVisuals({
    tasks: [{ status: "open" }, { status: "completed" }, { status: "cancelled" }],
  }, 0);
  assert.deepEqual(resolveVisual({ chart: {
    kind: "bar", dataset: "task_status", title: "Task progress", points: [{ label: "Fake", value: 99 }],
  } }, datasets, [], "").points.map(({ value }) => value), [1, 1]);
  const evidence = [{ chunkId: "d1", text: "Thiết kế dùng 12 giờ; Kiểm thử dùng 8 giờ." }];
  const chart = { kind: "bar", dataset: "document", title: "Thời gian", unit: "giờ",
    points: [{ label: "Kiểm thử", value: 12, source_id: "d1" }] };
  assert.equal(resolveVisual({ chart }, {}, evidence, ""), null);
  chart.points[0].value = 8;
  assert.equal(resolveVisual({ chart }, {}, evidence, "").points[0].value, 8);
  assert.equal(resolveVisual({ chart: { ...chart, dataset: "example" } }, {}, [], ""), null);
  assert.equal(resolveVisual({ chart: { ...chart, dataset: "example" } }, {}, [], "Vẽ dữ liệu mẫu").source, "Illustrative data");
});

test("assistant reactions require fresh cited speech and respect the cooldown", async (t) => {
  const f = fixture(t, { recapIntervalMs: 1 });
  const spoken = (id, at) => ({ ...segment(id, "Chốt xong rồi", at), utterance_at: new Date(at).toISOString() });
  const first = spoken("first", 1000);
  const second = spoken("second", 8000);
  const stale = spoken("stale", 15_000);
  const last = spoken("last", 75_000);
  f.setRun(({ segments }) => ({ status: "completed", output: {
    topics: [], reaction: { icon: "celebrate", source_id: segments.at(-1).id },
  } }));
  f.setSegments([first]);
  await f.tick(3000);
  f.setSegments([first, second]);
  await f.tick(10_000);
  f.setSegments([first, second, stale]);
  await f.tick(70_000);
  f.setSegments([first, second, stale, last]);
  await f.tick(77_000);
  assert.deepEqual(f.events.filter(({ event }) => event === "live:reaction").map(({ payload }) => payload.reaction.id),
    ["first", "last"]);
  assert.equal(f.saved.recap.reaction, undefined);
});
