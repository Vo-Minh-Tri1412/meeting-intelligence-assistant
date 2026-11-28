import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm-debug/index.js";
import { createMemoryCollection } from "../config/memoryCollection.js";
import { createInsightsStore } from "../live/insightsStore.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";
import { createMeetingOutcome } from "../meetings/outcome.js";
import { BatchJobs } from "../multitrack/jobs.js";
import { installMultiTrack } from "../multitrack/service.js";
import { CaptureStore } from "../multitrack/store.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const meetingId = "6ab7ed4a-f4a3-4e41-a372-f836f6afe609";
const hostEmail = "host@example.test";
const guestEmail = "guest@example.test";
const outsiderEmail = "outside@example.test";
const ack = (socket, event, payload) => socket.timeout(3000).emitWithAck(event, payload);

function adviceResult(socket) {
  return new Promise((resolve, reject) => {
    const done = ({ advice }) => {
      if (advice.status !== "answer") return;
      clearTimeout(timeout);
      socket.off("live:project-advice", done);
      resolve(advice);
    };
    const timeout = setTimeout(() => reject(Error("Timed out waiting for meeting advice")), 3000);
    socket.on("live:project-advice", done);
  });
}

test("MultiTrack sockets share live insights and End reviews the final transcript", { timeout: 15_000 }, async (t) => {
  const captureRoot = await mkdtemp(path.join(tmpdir(), "meeting-insights-"));
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  const io = new Server(server);
  const sockets = [];
  const capture = new CaptureStore(captureRoot);
  const collection = createMemoryCollection("multitrack-insights-test");
  const store = createInsightsStore(async () => collection);
  const batch = Promise.withResolvers();
  const reviewSaved = Promise.withResolvers();
  t.mock.method(BatchJobs.prototype, "enqueue", function (id) {
    const state = capture.required(id);
    state.job.status = "RUNNING";
    capture.save(state);
    this.onChange(id);
    batch.resolve(async (transcript) => {
      await writeFile(path.join(capture.dir(id), "merged_transcript.json"), JSON.stringify(transcript));
      state.job.status = "ASR_BATCH_BLOCKED";
      capture.save(state);
      this.onChange(id);
    });
  });
  const record = { meetId: meetingId, captureMode: "MULTITRACK", owner: { emailId: hostEmail }, participants: [hostEmail, guestEmail] };
  const getMeeting = async (id) => id === meetingId ? record : null;
  let time = Date.now();
  const prompts = [];
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  io.use((socket, next) => { socket.request.session = { user: { emailId: socket.handshake.auth.email } }; next(); });
  const pilot = installMultiTrack(app, io, {
    enabled: true, root, store: capture, getMeeting,
    meetingInsights: {
      store: {
        ...store,
        async save(id, field, value) {
          await store.save(id, field, value);
          if (field === "finalRecap") reviewSaved.resolve(value);
        },
      },
      now: () => time, tickMs: 60_000, report() {},
      loadContext: async () => ({ meeting: { purpose: "Thảo luận tính năng" } }),
      canReadProject: async () => true,
      async runJob(payload) {
        prompts.push(payload);
        if (payload.analysisMode === "final_recap") return { status: "completed", output: {
          topics: payload.segments.map(({ id, text }) => ({ title: "Kết luận", summary: text, source_ids: [id] })),
        } };
        const output = payload.analysisMode === "live_recap" ? {
          topics: [{ title: "Độ trễ phụ đề", summary: payload.segments[0].text, source_ids: [payload.segments[0].id] }],
          current_topic: "Cách cải thiện phụ đề",
        } : { kind: "answer", answer: "Đo độ trễ phụ đề trước khi chọn tính năng.", directions: [] };
        return { status: "completed", output };
      },
    },
  });
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await new Promise((resolve) => io.close(resolve));
    pilot.close();
    await capture.closeWriters();
    await rm(captureRoot, { recursive: true, force: true, maxRetries: 4 });
  });
  io.on("connection", (socket) => {
    pilot.register(socket);
    registerLiveHandlers(socket, {}, { loadMeeting: getMeeting, insights: pilot.insights });
  });
  if (!server.listening) await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function participant(email) {
    const socket = connect(origin, { auth: { email }, transports: ["websocket"], forceNew: true });
    sockets.push(socket);
    await once(socket, "connect", { signal: AbortSignal.timeout(3000) });
    return socket;
  }

  const host = await participant(hostEmail);
  assert.equal((await ack(host, "pilot:join", { meeting_id: meetingId })).type, "OK");
  const track = capture.start(meetingId, hostEmail, host.id, {
    consent: true, sample_rate: 16000, channels: 1, format: "f32le-interleaved", source_settings: {},
  });
  const journal = capture.streaming.journal(meetingId);
  const utterance = (key, text, start, end) => ({ key, revision: 1, status: "FINAL", text, source_sample_start: start, source_sample_end: end });
  const background = utterance("intro", "Phụ đề trễ khi có hai người nói.", 0, 16000);
  journal.commit(track, { rows: [background], processed: 16000, finalized: 16000 }, 1, 16000, "RUNNING");
  const first = once(host, "live:recap", { signal: AbortSignal.timeout(3000) });
  time += 180_000;
  pilot.insights.tick();
  const [{ recap }] = await first;
  assert.equal(recap.topics[0].summary, background.text);
  assert.equal(recap.approximateTime, true);

  const guest = await participant(guestEmail);
  assert.equal((await ack(guest, "pilot:join", { meeting_id: meetingId })).type, "OK");
  const secondMic = capture.start(meetingId, guestEmail, guest.id, {
    consent: true, sample_rate: 16000, channels: 1, format: "f32le-interleaved", source_settings: {},
  });
  const snapshot = await ack(guest, "live:insights:sync", { meetingId });
  assert.equal(snapshot.lateJoin, true);
  assert.deepEqual(snapshot.recap, recap);
  const source = new URL(`/pilot/${meetingId}/streaming`, origin);
  source.searchParams.set("segment_id", recap.topics[0].sources[0].id);
  const response = await fetch(source, { headers: { "x-user": guestEmail } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).segments.map(({ text }) => text), [background.text]);
  assert.equal((await fetch(source, { headers: { "x-user": outsiderEmail } })).status, 403);

  const outsider = await participant(outsiderEmail);
  assert.equal((await ack(outsider, "pilot:join", { meeting_id: meetingId })).type, "FAILED");
  assert.equal((await ack(outsider, "live:insights:sync", { meetingId })).ok, false);
  let leaked = false;
  outsider.on("live:project-advice", () => { leaked = true; });
  const awaiting = [adviceResult(host), adviceResult(guest)];
  const commit = (mic, seq, rows, through) => {
    const result = { rows, processed: through, finalized: through };
    journal.commit(mic, result, seq, through, "RUNNING");
    capture.streaming.onCommitted(meetingId, { track: mic, result, eof: false });
  };
  commit(track, 2, [utterance("request", "AI AI ơi, phân tích giúp", 20000, 40000)], 40000);
  commit(secondMic, 1, [utterance("guest", "Đội đang cân nhắc chi phí triển khai.", 33000, 43000)], 46000);
  commit(track, 3, [utterance("suffix", "nên cải thiện phụ đề hay thêm hỏi đáp?", 42000, 64000)], 96000);
  const [hostAnswer, guestAnswer] = await Promise.all(awaiting);
  assert.deepEqual(hostAnswer, guestAnswer);
  assert.equal(prompts.at(-1).question, "phân tích giúp nên cải thiện phụ đề hay thêm hỏi đáp?");
  assert.equal(leaked, false);
  assert.equal((await store.load(meetingId)).advice.answer, hostAnswer.answer);
  assert.equal((await store.load(meetingId)).recap.version, recap.version);

  guest.disconnect();
  const returned = await participant(guestEmail);
  assert.equal((await ack(returned, "pilot:join", { meeting_id: meetingId })).type, "OK");
  const rejoin = await ack(returned, "live:insights:sync", { meetingId });
  assert.deepEqual(rejoin.recap, recap);
  assert.deepEqual(rejoin.advice, guestAnswer);

  const flush = once(host, "pilot:flush-request", { signal: AbortSignal.timeout(3000) })
    .then(() => ack(host, "pilot:flush", { meeting_id: meetingId, track_id: track.track_id, final_sample: 0, final_sequence: 0 }));
  assert.equal((await ack(host, "pilot:end", { meeting_id: meetingId })).type, "OK");
  assert.equal((await flush).type, "OK");
  const finishBatch = await batch.promise;
  const empty = async () => createMemoryCollection("multitrack-insights-outcome-empty");
  const outcome = createMeetingOutcome({
    liveInsights: async () => collection, liveRuns: empty, liveProposals: empty, tasks: empty, events: empty,
  });
  const pending = await outcome(record, pilot.finalRecapStatus(meetingId));
  assert.equal(pending.summary.reviewStatus, "pending");
  assert.deepEqual(pending.summary.topics, []);
  assert.equal(pending.summary.reviewStage, "preparing");
  assert.equal(prompts.some(({ analysisMode }) => analysisMode === "final_recap"), false);

  const lateText = "Thống nhất sẽ đo độ trễ vào thứ Hai.";
  await finishBatch({ meeting_id: meetingId, segments: [
    { segment_id: "mapped", track_id: track.track_id, text: background.text, start_ms: 0, end_ms: 900, clock_status: "VALIDATED_RELATIVE" },
  ], unsynchronized_segments: [
    { segment_id: "unmapped", track_id: secondMic.track_id, text: lateText, clock_status: "UNVALIDATED" },
  ] });
  assert.equal((await reviewSaved.promise).status, "completed");
  const reviewPrompt = prompts.at(-1);
  assert.equal(reviewPrompt.analysisMode, "final_recap");
  assert.equal(reviewPrompt.segments[1].start_ms, null);
  assert.equal(reviewPrompt.partial, true);
  assert.equal(reviewPrompt.liveRecap, undefined);
  const finished = await outcome(record, pilot.finalRecapStatus(meetingId));
  assert.equal(finished.summary.reviewStatus, "completed");
  assert.equal(finished.summary.partial, true);
  assert.deepEqual(finished.summary.topics.map(({ summary }) => summary), [background.text, lateText]);
});
