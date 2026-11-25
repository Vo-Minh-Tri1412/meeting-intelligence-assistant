import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm-debug/index.js";
import { createMemoryCollection } from "../config/memoryCollection.js";
import { createInsightsStore } from "../live/insightsStore.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";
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

test("join, late recap sync, transcript evidence and spoken advice work across MultiTrack sockets", { timeout: 15_000 }, async (t) => {
  const captureRoot = await mkdtemp(path.join(tmpdir(), "meeting-insights-"));
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  const io = new Server(server);
  const sockets = [];
  const capture = new CaptureStore(captureRoot);
  const collection = createMemoryCollection("multitrack-insights-test");
  const store = createInsightsStore(async () => collection);
  const record = { meetId: meetingId, captureMode: "MULTITRACK", owner: { emailId: hostEmail }, participants: [hostEmail, guestEmail] };
  const getMeeting = async (id) => id === meetingId ? record : null;
  let time = Date.now();
  const prompts = [];
  app.use((req, _, next) => { req.session = { user: { emailId: req.headers["x-user"] } }; next(); });
  io.use((socket, next) => { socket.request.session = { user: { emailId: socket.handshake.auth.email } }; next(); });
  const pilot = installMultiTrack(app, io, {
    enabled: true, root, store: capture, getMeeting,
    meetingInsights: {
      store, now: () => time, tickMs: 60_000, report() {},
      loadContext: async () => ({ meeting: { purpose: "Thảo luận tính năng" } }),
      canReadProject: async () => true,
      async runJob(payload) {
        prompts.push(payload);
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
  commit(track, 2, [utterance("request", "Trợ lý ơi, phân tích giúp", 20000, 40000)], 40000);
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
});
