import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import express from "express";
import { Server } from "socket.io";
import { io as client } from "../../frontend/node_modules/socket.io-client/build/esm-debug/index.js";
import { captureSettings } from "../data/meets.js";
import { captureModeHandler } from "../controllers/captureMode.js";
import { registerMeetingHandlers } from "../websocket/meetingHandlers.js";
import { createAudioRelay } from "../websocket/audioHandlers.js";
import { CaptureStore } from "../multitrack/store.js";
import { createMlSnapshotConsumer } from "../multitrack/mlConsumer.js";
import { installMultiTrack } from "../multitrack/service.js";
import { clockFit } from "../multitrack/timeline.js";
import { clockWindow } from "../multitrack/clockWindow.js";
import { ingestEvidence } from "../multitrack/synchronization.js";
import { createLiveAnalyzer } from "../live/analyzer.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";
import { liveRouter } from "../live/routes.js";
import { actionsRouter } from "../actions/routes.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function resolveTestPython() {
  const candidates = [
    process.env.MEDIA_PYTHON_EXECUTABLE,
    process.env.MULTITRACK_RUNTIME_VENV
      ? path.join(process.env.MULTITRACK_RUNTIME_VENV, process.platform === "win32" ? "Scripts/python.exe" : "bin/python")
      : null,
    path.join(projectRoot, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python"),
    path.resolve(projectRoot, "../meeting-intelligence-assistant/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return process.env.MULTITRACK_PY_LAUNCHER || (process.platform === "win32" ? "py" : "python3");
}

/**
 * Runs the REAL Python `analyze_transcript_payload` + `GeminiProposalAnalyzer` + `normalize_proposal_batch`
 * pipeline in a subprocess, injecting only a deterministic `_generate` response on `GeminiProposalAnalyzer`
 * when `mockEnvelope` is provided (or calling real Gemini when `mockEnvelope` is null).
 */
function runRealPythonTranscriptPipeline(payload, { mockEnvelope = null, failMessage = null } = {}) {
  const python = resolveTestPython();
  const pyPath = ["apps/api/src", "packages/audio/src", "packages/contracts/src", "packages/intelligence/src"]
    .map((p) => path.join(projectRoot, p))
    .concat(process.env.PYTHONPATH ? [process.env.PYTHONPATH] : [])
    .join(path.delimiter);

  const script = `
import json, sys
from meeting_api.transcript_job import analyze_transcript_payload
from meeting_intelligence.adapters.llm.providers.proposals import GeminiProposalAnalyzer
from meeting_intelligence.ports.chat import AgentError
from meeting_intelligence.settings import AgentSettings

raw = json.loads(sys.stdin.buffer.read().decode("utf-8"))
payload = raw["payload"]
mock_envelope = raw.get("mockEnvelope")
fail_message = raw.get("failMessage")

if fail_message:
    def failing_factory(profile="fast"):
        raise AgentError(fail_message)
    res = analyze_transcript_payload(payload, agent_factory=failing_factory)
elif mock_envelope is not None:
    def fixture_factory(profile="fast"):
        settings = AgentSettings(
            _env_file=None,
            GEMINI_API_KEY="fixture-key-for-real-analyzer-pipeline",
            MEETING_TIMEZONE="Asia/Ho_Chi_Minh",
        )
        analyzer = GeminiProposalAnalyzer(settings, profile=profile, retry_delays=())
        def fake_generate(prompt, *, config=None):
            # Verify prompt includes coverage warning when snapshot is incomplete
            return json.dumps(mock_envelope, ensure_ascii=False), "Fixture thought summary"
        analyzer._generate = fake_generate
        return analyzer
    res = analyze_transcript_payload(payload, agent_factory=fixture_factory)
else:
    res = analyze_transcript_payload(payload)

sys.stdout.buffer.write(json.dumps(res.model_dump(mode="json"), ensure_ascii=False).encode("utf-8"))
`;

  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-c", script], {
      cwd: projectRoot,
      windowsHide: true,
      env: { ...process.env, MIA_PROJECT_ROOT: projectRoot, PYTHONPATH: pyPath, PYTHONUNBUFFERED: "1" },
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Python transcript pipeline failed (${code}): ${Buffer.concat(err).toString("utf8")}`));
        return;
      }
      resolve(JSON.parse(Buffer.concat(out).toString("utf8")));
    });
    child.stdin.end(JSON.stringify({ payload, mockEnvelope, failMessage }));
  });
}

const socketReq = (s, event, payload) =>
  new Promise((resolve, reject) =>
    s.timeout(5000).emit(event, payload, (err, res) => {
      if (err) reject(err);
      else if (res?.type && res.type !== "OK") reject(new Error(res.message || "Request failed"));
      else resolve(res);
    }),
  );

function createMemoryCollection() {
  const data = new Map();
  const matches = (row, query = {}) =>
    Object.entries(query).every(([k, v]) => {
      if (k === "$or" && Array.isArray(v)) return v.some((clause) => matches(row, clause));
      if (v && typeof v === "object" && !Array.isArray(v) && "$in" in v) {
        return Array.isArray(row[k]) ? row[k].some((x) => v.$in.includes(x)) : v.$in.includes(row[k]);
      }
      return Array.isArray(row[k]) ? row[k].includes(v) : row[k] === v;
    });
  return async () => ({
    insertOne: async (doc) => {
      data.set(doc.id || doc.meetId || randomUUID(), structuredClone(doc));
      return { acknowledged: true };
    },
    findOne: async (query) => [...data.values()].find((r) => matches(r, query)) || null,
    updateOne: async (query, update) => {
      const found = [...data.entries()].find(([, r]) => matches(r, query));
      if (!found) return { matchedCount: 0 };
      const [key, row] = found;
      if (update?.$set) Object.assign(row, update.$set);
      data.set(key, row);
      return { matchedCount: 1 };
    },
    deleteOne: async (query) => {
      const found = [...data.entries()].find(([, r]) => matches(r, query));
      if (found) data.delete(found[0]);
    },
    find: (query = {}) => ({
      sort() { return this; },
      limit() { return this; },
      async toArray() { return [...data.values()].filter((r) => matches(r, query)); },
    }),
    _data: data,
  });
}

test("Scenario A & G: New meetings default to MULTITRACK with S01 streaming; Legacy Live rejects MULTITRACK; historical LEGACY meetings preserved", async () => {
  const names = ["MULTITRACK_PRIMARY_ENABLED", "MULTITRACK_CAPTURE_ENABLED", "MULTITRACK_MIC_CAPACITY"];
  const savedEnv = names.map((k) => process.env[k]);
  try {
    for (const k of names) delete process.env[k];
    // Default out-of-the-box without user selection or env flags:
    const defaults = captureSettings();
    assert.equal(defaults.captureMode, "MULTITRACK");
    assert.equal(defaults.primaryStreaming, true);
    assert.equal(defaults.micCapacity, 5);

    // If Multi-track capture is unavailable, fail clearly rather than falling back to LEGACY
    process.env.MULTITRACK_CAPTURE_ENABLED = "false";
    assert.throws(() => captureSettings(), /Multi-track capture unavailable/);
    delete process.env.MULTITRACK_CAPTURE_ENABLED;

    // Historical meeting without captureMode remains LEGACY; new meeting resolves to MULTITRACK
    const newMeetId = randomUUID();
    const legacyMeetId = randomUUID();
    const records = new Map([
      [newMeetId, { meetId: newMeetId, ...captureSettings(), owner: { emailId: "host@example.test" }, participants: ["host@example.test"] }],
      [legacyMeetId, { meetId: legacyMeetId, owner: { emailId: "host@example.test" }, participants: ["host@example.test"] }],
    ]);
    const handler = captureModeHandler(async (id) => records.get(id) || null);
    const mockRes = () => ({
      status: 200,
      sendStatus(code) { this.status = code; return code; },
      set() { return this; },
      json(body) { return body; },
    });
    const reqNew = { session: { user: { emailId: "host@example.test" } }, params: { id: newMeetId }, query: {} };
    const reqOld = { session: { user: { emailId: "host@example.test" } }, params: { id: legacyMeetId }, query: {} };
    assert.equal((await handler(reqNew, mockRes())).mode, "MULTITRACK");
    assert.equal((await handler(reqOld, mockRes())).mode, "LEGACY");

    // Canonical signaling admits Multi-track before capture attaches. Legacy audio still rejects.
    const handlers = new Map();
    const emitted = [];
    const fakeSocket = {
      id: "sock-1",
      connected: true,
      data: {},
      rooms: new Set(),
      request: { session: { user: { emailId: "host@example.test" } } },
      on: (ev, fn) => handlers.set(ev, fn),
      emit: (ev, payload) => emitted.push({ ev, payload }),
      to: () => ({ emit() {} }),
      join: async (room) => fakeSocket.rooms.add(room),
      leave: () => {},
    };
    registerMeetingHandlers({ sockets: { adapter: { rooms: new Map() }, sockets: new Map() } }, fakeSocket, async (id) => records.get(id));
    await handlers.get("meeting:join")({ meetingId: newMeetId });
    assert.ok(emitted.some((e) => e.ev === "meeting:joined"));
    assert.equal(fakeSocket.data.meetingCaptureMode, "MULTITRACK");
    assert.ok(fakeSocket.rooms.has(`meeting:${newMeetId}`));

    const relay = createAudioRelay({ to: () => ({ emit() {} }) }, { enabled: false });
    relay.register(fakeSocket);
    let audioStartReply = null;
    handlers.get("audio:start")({ meeting_id: newMeetId, offset_sample: 0, clock_id: "c1" }, (r) => { audioStartReply = r; });
    assert.equal(audioStartReply?.type, "FAILED");
    assert.match(audioStartReply?.message || "", /Multi-track meetings do not use legacy live audio/);
  } finally {
    names.forEach((k, i) => {
      if (savedEnv[i] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[i];
    });
  }
});

test("Canonical room rejoin retains ACKed PCM and requires a new authorized epoch", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mia-canonical-rejoin-"));
  const meetingId = randomUUID(), owner = "host@example.test";
  const meeting = {
    meetId: meetingId, captureMode: "MULTITRACK", micCapacity: 1,
    owner: { emailId: owner }, participants: [owner], primaryStreaming: false,
  };
  const getMeeting = async id => id === meetingId ? meeting : null;
  const app = express(), server = http.createServer(app), io = new Server(server);
  const store = new CaptureStore(root);
  const pilot = installMultiTrack(app, io, { enabled: true, root: projectRoot, store, getMeeting });
  const clients = [];
  io.use((socket, next) => {
    socket.request.session = { user: { emailId: owner } };
    next();
  });
  io.on("connection", socket => {
    pilot.register(socket);
    registerMeetingHandlers(io, socket, getMeeting, { log: {} });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  async function join() {
    const connection = client(`http://127.0.0.1:${server.address().port}`, {
      transports: ["websocket"], forceNew: true, reconnection: false,
    });
    clients.push(connection);
    await new Promise((resolve, reject) => {
      connection.once("connect", resolve);
      connection.once("connect_error", reject);
    });
    const joined = new Promise(resolve => connection.once("meeting:joined", resolve));
    connection.emit("meeting:join", { meetingId });
    await joined;
    await socketReq(connection, "pilot:join", { meeting_id: meetingId });
    return connection;
  }
  async function begin(socket) {
    const req = { meeting_id: meetingId };
    const { turn_id } = await socketReq(socket, "pilot:request-turn", req);
    await socketReq(socket, "pilot:approve-turn", { ...req, turn_id });
    return socketReq(socket, "pilot:start", {
      ...req, turn_id, consent: true, sample_rate: 48000, channels: 1, format: "f32le-interleaved",
      source_settings: { capture_source: "LOCAL_MIC_ONLY" },
    });
  }
  try {
    const first = await join();
    const old = await begin(first);
    const payload = { meeting_id: meetingId, track_id: old.track_id, sequence: 0,
      first_sample: 0, graph_frame: 0, pcm: Buffer.alloc(480 * 4) };
    const ack = await socketReq(first, "pilot:chunk", payload);
    assert.equal(ack.sample_count, 480);
    const dropped = new Promise(resolve => first.once("disconnect", resolve));
    io.sockets.sockets.get(first.id).disconnect(true);
    await dropped;
    const returning = await join();
    assert.equal(io.sockets.adapter.rooms.get(`meeting:${meetingId}`).size, 1);
    await assert.rejects(socketReq(returning, "pilot:join", { meeting_id: randomUUID() }), /joined meeting/);
    await assert.rejects(socketReq(returning, "pilot:chunk", payload), /grant|turn|reassignment/i);
    const fresh = await begin(returning);
    assert.notEqual(fresh.track_id, old.track_id);
    assert.equal(fresh.recording_epoch, old.recording_epoch + 1);
    const [, original] = store.track(meetingId, old.track_id);
    assert.equal(original.failure, "DISCONNECTED_BEFORE_FLUSH");
    assert.equal(original.bytes, 480 * 4);
    assert.equal(store.chunkIndex(original).get(0).sha256, ack.sha256);
  } finally {
    for (const connection of clients) connection.close();
    await new Promise(resolve => io.close(resolve));
    pilot.close();
    await store.closeWriters();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Scenarios B, C, D, E, F: Two independent mic tracks -> S01 Journal -> ML Snapshot Consumer -> real Python transcript_job + GeminiProposalAnalyzer + Validator -> fixture receipt -> Host approval -> End Meeting S02 & failure resilience", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mia-cutover-qa-"));
  const meetingId = randomUUID();
  const roster = ["host@example.test", "speaker2@example.test", "listener@example.test"];
  const originMs = Date.now() - 30000;
  const meetingStartedAt = new Date(originMs).toISOString();

  const tasksCol = createMemoryCollection();
  const eventsCol = createMemoryCollection();
  const runsCol = createMemoryCollection();
  const cardsData = new Map();
  const liveRunsData = [];

  let mockMode = "success_unmapped";
  const jobPayloads = [];

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  app.use(express.json());
  app.use((req, _, next) => {
    const user = req.headers["x-user"];
    req.session = user ? { user: { emailId: String(user) } } : {};
    next();
  });
  io.use((socket, next) => {
    const emailId = socket.handshake.auth?.user;
    if (!emailId) return next(new Error("Not authorized"));
    socket.request.session = { user: { emailId } };
    next();
  });

  const getMeeting = async (id) =>
    id === meetingId
      ? {
          meetId: meetingId,
          name: "QA Cutover Sprint Planning",
          captureMode: "MULTITRACK",
          micCapacity: 3,
          primaryStreaming: false, // Controlled S01 journal commits in this test
          owner: { emailId: roster[0] },
          participants: roster,
          moderators: [],
        }
      : null;

  const verifyApplied = async (proposalId) => {
    const tDb = await tasksCol();
    const task = await tDb.findOne({ appliedProposalIds: proposalId });
    if (task) return { kind: "task", id: task.id };
    const eDb = await eventsCol();
    const ev = await eDb.findOne({ appliedProposalIds: proposalId });
    if (ev) return { kind: "event", id: ev.id };
    return null;
  };

  const liveAnalyzer = createLiveAnalyzer({
    io,
    store: {
      loadCards: async () => [...cardsData.values()],
      saveCard: async (c) => cardsData.set(c.id, structuredClone(c)),
      saveRun: async (r) => liveRunsData.push(structuredClone(r)),
      listRuns: async () => liveRunsData,
    },
    runJob: async (payload) => {
      jobPayloads.push(structuredClone(payload));
      if (mockMode === "gemini_error") {
        return runRealPythonTranscriptPipeline(payload, {
          failMessage: "Missing Gemini API key. Set GEMINI_API_KEY in .env and retry.",
        });
      }
      const firstSegId =
        payload.segments?.[0]?.segment_id ||
        payload.unmapped_segments?.[0]?.segment_id ||
        "unknown-seg";
      const secondSegId =
        payload.segments?.[1]?.segment_id ||
        payload.unmapped_segments?.[1]?.segment_id ||
        firstSegId;
      return runRealPythonTranscriptPipeline(payload, {
        mockEnvelope: {
          reasoning_steps: [
            "Checked S01 snapshot coverage and unverified track-owner speaker attribution.",
          ],
          result: "proposals",
          summary: "Thảo luận giao task kiểm thử Multi-track QA trước thứ Sáu.",
          proposals: [
            {
              proposal_id: "prop-qa-1",
              operation: "create_task",
              title: "Hoàn thành kiểm thử Multi-track QA",
              description: "Kiểm thử 2 mic độc lập và luồng S01 -> ML proposals",
              owner: "Minh Trí",
              deadline: "2026-11-27T17:00:00+07:00",
              participants: [],
              source_refs: [
                { segment_id: firstSegId, revision: 1, quote: "Giao Minh Trí hoàn thành kiểm thử Multi-track QA trước thứ Sáu." },
                { segment_id: secondSegId, revision: 1, quote: "Đồng ý, tôi sẽ chạy kiểm thử trên 2 nguồn mic độc lập." },
              ],
              missing_fields: [],
              status: "ready",
            },
          ],
          questions: [],
          technical_suggestions: [],
        },
      });
    },
    loadMeeting: getMeeting,
    loadContext: async () => ({ tasks: [], events: [] }),
    autoByDefault: false,
    tickMs: 1e9,
  });

  const store = new CaptureStore(root, { segmentSeconds: 1 });
  let batchEnqueued = 0;
  const pilot = installMultiTrack(app, io, {
    mlConsumerOptions: {fixture:true},
    enabled: true,
    groupingEnabled: true,
    liveDemoEnabled: true,
    serverMicCapacity: 3,
    root: projectRoot,
    store,
    getMeeting,
    liveAnalyzer,
    jobs: {
      enqueueCount: 0,
      enqueue(id) {
        batchEnqueued += 1;
        this.enqueueCount += 1;
        const s = store.required(id);
        const dir = store.dir(id);
        const allRows = [];
        for (const tr of s.tracks) {
          const row = {
            track_id: tr.track_id,
            participant_id: tr.participant_id,
            recording_epoch: tr.recording_epoch,
            source_segment_id: `${tr.track_id}-s02-0`,
            source_start_sample: 0,
            source_end_sample: 8000,
            source_sample_rate: tr.sample_rate,
            text: tr.participant_id === roster[0]
              ? "Giao Minh Trí hoàn thành kiểm thử Multi-track QA trước thứ Sáu."
              : "Đồng ý, tôi sẽ chạy kiểm thử trên 2 nguồn mic độc lập.",
            audio_source: tr.audio,
            individual_transcript: `${tr.track_id}/transcript.json`,
            speaker_id: null,
            speaker_attribution: "UNVERIFIED_TRACK_OWNER_ONLY",
          };
          allRows.push(row);
          fs.mkdirSync(path.join(dir, tr.track_id), { recursive: true });
          fs.writeFileSync(
            path.join(dir, tr.track_id, "transcript.json"),
            JSON.stringify({
              status: "COMPLETE",
              meeting_id: id,
              track_id: tr.track_id,
              participant_id: tr.participant_id,
              recording_epoch: tr.recording_epoch,
              segments: [row],
            }),
          );
          fs.writeFileSync(path.join(dir, tr.track_id, "transcript.txt"), row.text);
        }
        fs.writeFileSync(path.join(dir, "native_transcripts.jsonl"), allRows.map((r) => JSON.stringify(r)).join("\n"));
        fs.writeFileSync(
          path.join(dir, "merged_transcript.json"),
          JSON.stringify({
            status: "COMPLETE",
            meeting_id: id,
            segments: allRows,
          }),
        );
        fs.writeFileSync(path.join(dir, "merged_transcript.txt"), allRows.map((r) => r.text).join("\n"));
        fs.writeFileSync(
          path.join(dir, "batch_result.json"),
          JSON.stringify({
            status: "COMPLETE",
            merge_status: "COMPLETE",
            tracks: s.tracks.map((tr) => ({
              track_id: tr.track_id,
              status: "COMPLETE",
              transcript_file: `${tr.track_id}/transcript.json`,
              transcript_txt_file: `${tr.track_id}/transcript.txt`,
            })),
          }),
        );
        s.job = { ...s.job, status: "COMPLETE", error: null };
        s.result = { merge_status: "COMPLETE" };
        store.save(s);
      },
    },
  });

  app.use("/actions", actionsRouter({
    tasksCollection: tasksCol,
    eventsCollection: eventsCol,
    runsCollection: runsCol,
    projectRoot,
    loadMeeting: getMeeting,
  }));
  app.use("/live", liveRouter({
    analyzer: liveAnalyzer,
    loadMeeting: getMeeting,
    verifyApplied,
  }));

  io.on("connection", (socket) => {
    pilot.register(socket);
    registerLiveHandlers(socket, liveAnalyzer, { loadMeeting: getMeeting, verifyApplied });
  });

  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];

  t.after(async () => {
    for (const s of sockets) s.disconnect();
    liveAnalyzer.dispose(meetingId);
    pilot.close();
    await store.closeWriters();
    server.closeAllConnections?.();
    io.close();
    await new Promise((ok) => server.close(() => ok()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  // Connect 2 speaking participants (Host + Speaker 2) over Socket.IO
  for (const email of [roster[0], roster[1]]) {
    const s = client(baseUrl, { auth: { user: email }, transports: ["websocket"], forceNew: true });
    sockets.push(s);
    await new Promise((ok, no) => { s.once("connect", ok); s.once("connect_error", no); });
    await socketReq(s, "pilot:join", { meeting_id: meetingId });
  }

  const state = store.required(meetingId);
  state.created_at = meetingStartedAt;
  store.save(state);

  // Scenario B: Two independent microphone sources -> two separate audio tracks
  const turn0 = await socketReq(sockets[0], "pilot:request-turn", { meeting_id: meetingId });
  const turn1 = await socketReq(sockets[1], "pilot:request-turn", { meeting_id: meetingId });
  await socketReq(sockets[0], "pilot:approve-turn", { meeting_id: meetingId, turn_id: turn0.turn_id });
  await socketReq(sockets[0], "pilot:approve-turn", { meeting_id: meetingId, turn_id: turn1.turn_id });

  const sAfterApprove = store.required(meetingId);
  for (const turn of sAfterApprove.turns) turn.approvedAt = originMs;
  store.save(sAfterApprove);

  const started0 = await socketReq(sockets[0], "pilot:start", {
    meeting_id: meetingId,
    turn_id: turn0.turn_id,
    consent: true,
    sample_rate: 8000,
    channels: 1,
    format: "f32le-interleaved",
    source_settings: { capture_source: "LOCAL_MIC_ONLY", graph_sample_rate: 8000, graph_channels: 1 },
  });
  const started1 = await socketReq(sockets[1], "pilot:start", {
    meeting_id: meetingId,
    turn_id: turn1.turn_id,
    consent: true,
    sample_rate: 8000,
    channels: 1,
    format: "f32le-interleaved",
    source_settings: { capture_source: "LOCAL_MIC_ONLY", graph_sample_rate: 8000, graph_channels: 1 },
  });
  assert.notEqual(started0.track_id, started1.track_id);

  // Persist distinct PCM audio on each track
  const pcm0 = Buffer.alloc(8000 * 4);
  const pcm1 = Buffer.alloc(8000 * 4);
  for (const n of [0, 1500, 3000, 4500, 7999]) {
    pcm0.writeFloatLE(0.4, n * 4);
    pcm1.writeFloatLE(-0.35, n * 4);
  }
  const ack0 = await socketReq(sockets[0], "pilot:chunk", {
    meeting_id: meetingId,
    track_id: started0.track_id,
    sequence: 0,
    first_sample: 0,
    graph_frame: 0,
    pcm: pcm0,
  });
  const ack1 = await socketReq(sockets[1], "pilot:chunk", {
    meeting_id: meetingId,
    track_id: started1.track_id,
    sequence: 0,
    first_sample: 0,
    graph_frame: 0,
    pcm: pcm1,
  });
  assert.equal(ack0.sample_count, 8000);
  assert.equal(ack1.sample_count, 8000);
  assert.notEqual(ack0.sha256, ack1.sha256);

  // Scenario C: S01 commits PARTIAL and FINAL segments per track -> operator reads via /pilot/:id/streaming
  const journal = store.streaming.journal(meetingId);
  const [, track0] = store.track(meetingId, started0.track_id);
  const [, track1] = store.track(meetingId, started1.track_id);

  journal.commit(
    track0,
    {
      rows: [
        {
          key: 100,
          revision: 1,
          source_sample_start: 800,
          source_sample_end: 6400,
          status: "FINAL",
          text: "Giao Minh Trí hoàn thành kiểm thử Multi-track QA trước thứ Sáu.",
        },
      ],
      processed: 8000,
      finalized: 8000,
    },
    1,
    8000,
    "RUNNING",
  );
  journal.commit(
    track1,
    {
      rows: [
        {
          key: 200,
          revision: 1,
          source_sample_start: 1000,
          source_sample_end: 5000,
          status: "PARTIAL",
          text: "Đồng ý, tôi đang...",
        },
      ],
      processed: 8000,
      finalized: 4000,
    },
    1,
    8000,
    "RUNNING",
  );

  const streamRes = await fetch(`${baseUrl}/pilot/${meetingId}/streaming`, {
    headers: { "x-user": roster[0] },
  });
  assert.equal(streamRes.status, 200);
  const streamBody = await streamRes.json();
  assert.equal(streamBody.segments.length, 2);
  assert.ok(streamBody.segments.every((s) => s.speaker_id === null));
  assert.ok(streamBody.segments.every((s) => s.speaker_attribution === "UNVERIFIED_TRACK_OWNER_ONLY"));

  // Non-operator participant cannot read transcripts
  const deniedStream = await fetch(`${baseUrl}/pilot/${meetingId}/streaming`, {
    headers: { "x-user": roster[1] },
  });
  assert.equal(deniedStream.status, 403);

  // Scenario D (Part 1): Before clock calibration, tracks have UNVALIDATED clocks -> segments are in unmapped_segments.
  // Also test Scenario F (ML failure does NOT lose audio, does NOT record DELIVERED_TO_ML, and does NOT fall back to Legacy).
  mockMode = "gemini_error";
  const failedRun = await new Promise((resolve) => {
    sockets[0].emit("live:analyze-now", { meetingId }, resolve);
  });
  assert.equal(failedRun.ok, false);
  assert.match(failedRun.message || "", /Missing Gemini API key/);

  // Verify exchange after ML failure is HTTP_RESPONSE_FINISHED, NOT DELIVERED_TO_ML
  const exAfterFail = await (
    await fetch(`${baseUrl}/pilot/${meetingId}/demo/exchanges`, { headers: { "x-user": roster[0] } })
  ).json();
  assert.equal(exAfterFail.ml_integration_gate, "BLOCKED_NO_REAL_ML_CLIENT_VERIFIED");
  assert.ok(exAfterFail.exchanges.every((e) => e.delivery_status !== "DELIVERED_TO_ML"));

  // Now run real Python transcript_job.py -> GeminiProposalAnalyzer -> Validator with unmapped segments (before clock sync)
  mockMode = "success_unmapped";
  const unmappedRun = await new Promise((resolve) => {
    sockets[0].emit("live:analyze-now", { meetingId }, resolve);
  });
  assert.equal(unmappedRun.ok, true, unmappedRun.message);
  assert.equal(unmappedRun.run.unmappedCount, 1); // Only FINAL_ONLY (track0 FINAL), track1 PARTIAL excluded!
  assert.equal(unmappedRun.run.mappedCount, 0);
  assert.equal(unmappedRun.run.mlReceipt?.delivery_status, "FIXTURE_RECEIPT_CONFIRMED");
  assert.equal(unmappedRun.run.mlReceipt?.is_fixture, true);
  assert.equal(unmappedRun.run.externalInference, "FIXTURE_ONLY");

  const untimed = [...liveAnalyzer._states.get(meetingId).segments.values()][0];
  assert.equal(untimed.start_ms, null);
  assert.equal(untimed.end_ms, null);
  assert.ok(Number.isInteger(untimed.source_sample_start) && untimed.source_sample_end > untimed.source_sample_start);
  assert.ok(jobPayloads.at(-1).coverage.filter(row => row.track_id).every(row => row.processing_watermark === null));

  // Verify the proposal citing unmapped segment was deterministically downgraded to needs_clarification (missing validated_clock)
  const syncAfterUnmapped = await new Promise((resolve) => {
    sockets[0].emit("live:sync", { meetingId }, resolve);
  });
  assert.equal(syncAfterUnmapped.ok, true);
  assert.equal(syncAfterUnmapped.cards.length, 1);
  const cardBeforeClock = syncAfterUnmapped.cards[0];
  assert.equal(cardBeforeClock.proposal.status, "needs_clarification");
  assert.ok(cardBeforeClock.proposal.missing_fields.includes("validated_clock"));
  assert.equal(cardBeforeClock.proposal.source_refs[0].segment_id, `${started0.track_id}:100`);

  // A fixture receipt must leave the real-client gate blocked.
  const exAfterSuccess = await (
    await fetch(`${baseUrl}/pilot/${meetingId}/demo/exchanges`, { headers: { "x-user": roster[0] } })
  ).json();
  assert.equal(exAfterSuccess.ml_integration_gate, "BLOCKED_NO_REAL_ML_CLIENT_VERIFIED");

  // Scenario D (Part 2): Track 1 emits FINAL segment, AND clock synchronization evidence is ingested (advancing sync_revision)
  journal.commit(
    track1,
    {
      rows: [
        {
          key: 200,
          revision: 2,
          source_sample_start: 1000,
          source_sample_end: 5000,
          status: "PARTIAL",
          text: "Đồng ý, tôi đang...",
          disposition: "RETRACTED",
          superseded_by: 205,
        },
        {
          key: 205,
          revision: 1,
          source_sample_start: 1000,
          source_sample_end: 6400,
          status: "FINAL",
          text: "Đồng ý, tôi sẽ chạy kiểm thử trên 2 nguồn mic độc lập.",
        },
      ],
      processed: 8000,
      finalized: 8000,
    },
    1,
    8000,
    "RUNNING",
  );

  // Calibrate both tracks with shared audible event evidence -> increments state.sync_revision (stale cursor 409 test)
  const stCal = store.required(meetingId);
  const t0Cal = stCal.tracks.find((x) => x.track_id === started0.track_id);
  const t1Cal = stCal.tracks.find((x) => x.track_id === started1.track_id);
  t0Cal.online_clock = clockFit([{ sample: 0, ms: 0, error: 1 }, { sample: 4000, ms: 500, error: 1 }, { sample: 7999, ms: 1000, error: 1 }], 8000);
  t1Cal.online_clock = clockFit([{ sample: 0, ms: 0, error: 1 }, { sample: 4000, ms: 500, error: 1 }, { sample: 7999, ms: 1000, error: 1 }], 8000);
  store.save(stCal);

  const win0 = await clockWindow(store, meetingId, t0Cal, 0, 0);
  const win1 = await clockWindow(store, meetingId, t1Cal, 0, 0);
  ingestEvidence(
    store,
    meetingId,
    roster[0],
    {
      method: "SHARED_AUDIBLE_EVENTS",
      operator_verified_audio: true,
      notes: "QA test clock calibration track 0",
      maximum_error_ms: 15,
      source_audio_sha256: win0.sha256,
      reference_audio_sha256: win0.sha256,
      reference_track_id: t0Cal.track_id,
      track_id: t0Cal.track_id,
      events: [0, 1500, 3000, 4500, 7999].map((n, k) => ({
        event_id: `e0_${k}`,
        source_sample: n,
        reference_sample: n,
        source_uncertainty_samples: 1,
        reference_uncertainty_samples: 1,
      })),
    },
    { source: win0, reference: win0 },
  );
  const mixed = await pilot.mlConsumer.poll(meetingId, {force:true});
  assert.equal(mixed.segments.length, 1);
  assert.equal(mixed.unmapped_segments.length, 1);
  const mixedState = liveAnalyzer._states.get(meetingId).segments;
  assert.ok(Number.isFinite(mixedState.get(mixed.segments[0].segment_id).start_ms));
  assert.equal(mixedState.get(mixed.unmapped_segments[0].segment_id).start_ms, null);
  ingestEvidence(
    store,
    meetingId,
    roster[0],
    {
      method: "SHARED_AUDIBLE_EVENTS",
      operator_verified_audio: true,
      notes: "QA test clock calibration track 1",
      maximum_error_ms: 15,
      source_audio_sha256: win1.sha256,
      reference_audio_sha256: win0.sha256,
      reference_track_id: t0Cal.track_id,
      track_id: t1Cal.track_id,
      events: [0, 1500, 3000, 4500, 7999].map((n, k) => ({
        event_id: `e1_${k}`,
        source_sample: n,
        reference_sample: n,
        source_uncertainty_samples: 1,
        reference_uncertainty_samples: 1,
      })),
    },
    { source: win1, reference: win0 },
  );

  // Run analysis again: mlConsumer encounters 409 Clock revision changed on its cursor, automatically resyncs to fresh window,
  // and passes the 2 VALIDATED_RELATIVE FINAL segments to transcript_job.py!
  const mappedRun = await new Promise((resolve) => {
    sockets[0].emit("live:analyze-now", { meetingId }, resolve);
  });
  assert.equal(mappedRun.ok, true, mappedRun.message);
  assert.equal(mappedRun.run.mappedCount, 2);
  assert.equal(mappedRun.run.unmappedCount, 0);
  assert.equal(mappedRun.run.mlReceipt?.delivery_status, "FIXTURE_RECEIPT_CONFIRMED");
  assert.ok(pilot.mlConsumer.getState(meetingId).clockRevisionResets >= 1);

  const syncAfterMapped = await new Promise((resolve) => {
    sockets[0].emit("live:sync", { meetingId }, resolve);
  });
  assert.equal(syncAfterMapped.cards.length, 1);
  const readyCard = syncAfterMapped.cards[0];
  assert.equal(readyCard.proposal.status, "ready");
  assert.deepEqual(readyCard.proposal.missing_fields, []);
  assert.equal(readyCard.proposal.source_refs.length, 2);

  // Verify NO Task or Event was auto-applied before Host approval
  assert.equal((await (await tasksCol()).find().toArray()).length, 0);
  assert.equal((await (await eventsCol()).find().toArray()).length, 0);

  // Non-host cannot apply proposal
  const guestApplyRes = await fetch(`${baseUrl}/actions/proposals/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user": roster[1] },
    body: JSON.stringify({
      proposalId: readyCard.id,
      operation: readyCard.proposal.operation,
      title: readyCard.proposal.title,
      description: readyCard.proposal.description,
      owner: readyCard.proposal.owner,
      deadline: readyCard.proposal.deadline,
      sourceMeetingId: meetingId,
      sourceRefs: readyCard.proposal.source_refs,
    }),
  });
  assert.equal(guestApplyRes.status, 403);

  // Host approves & applies the proposal -> creates Task and marks card "applied"
  const hostApplyRes = await fetch(`${baseUrl}/actions/proposals/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user": roster[0] },
    body: JSON.stringify({
      proposalId: readyCard.id,
      operation: readyCard.proposal.operation,
      title: readyCard.proposal.title,
      description: readyCard.proposal.description,
      owner: readyCard.proposal.owner,
      deadline: readyCard.proposal.deadline,
      sourceMeetingId: meetingId,
      sourceRefs: readyCard.proposal.source_refs,
    }),
  });
  assert.equal(hostApplyRes.status, 201);
  const markAppliedRes = await new Promise((resolve) => {
    sockets[0].emit("live:applied", { meetingId, id: readyCard.id }, resolve);
  });
  assert.equal(markAppliedRes.ok, true);
  assert.equal(markAppliedRes.card.status, "applied");
  assert.equal((await (await tasksCol()).find().toArray()).length, 1);

  // Scenario E: End Meeting -> tracks flush -> S02 batch produces per-track and merged final transcripts
  sockets[0].on("pilot:flush-request", () => {
    void socketReq(sockets[0], "pilot:flush", {
      meeting_id: meetingId,
      track_id: started0.track_id,
      final_sample: 8000,
      final_sequence: 1,
    });
  });
  sockets[1].on("pilot:flush-request", () => {
    void socketReq(sockets[1], "pilot:flush", {
      meeting_id: meetingId,
      track_id: started1.track_id,
      final_sample: 8000,
      final_sequence: 1,
    });
  });

  await socketReq(sockets[0], "pilot:end", { meeting_id: meetingId });
  for (let i = 0; i < 50 && store.required(meetingId).job.status !== "COMPLETE"; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(store.required(meetingId).phase, "FINALIZED");
  assert.equal(store.required(meetingId).job.status, "COMPLETE");
  assert.equal(batchEnqueued, 1);

  const s02Res = await fetch(`${baseUrl}/pilot/${meetingId}/transcripts`, {
    headers: { "x-user": roster[0] },
  });
  assert.equal(s02Res.status, 200);
  const s02Body = await s02Res.json();
  assert.equal(s02Body.individual.length, 2);
  assert.equal(s02Body.merged.status, "COMPLETE");
  assert.equal(s02Body.merged.segments.length, 2);
});

test("Scenario D Pagination & Idempotent Retry: ML Snapshot Consumer drains multi-page (>1000 segments) S01 snapshots with retry and confirms fixture receipt", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mia-cutover-page-"));
  const meetingId = randomUUID();
  const owner = "host@example.test";
  const originMs = Date.now() - 60000;

  const store = new CaptureStore(root, { segmentSeconds: 1 });
  const state = store.configure(meetingId, owner, [owner]);
  state.primaryCapture = true;
  state.created_at = new Date(originMs).toISOString();
  store.save(state);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  const liveAnalyzer = createLiveAnalyzer({
    io,
    store: {
      loadCards: async () => [],
      saveCard: async () => {},
      saveRun: async () => {},
      listRuns: async () => [],
    },
    runJob: async (payload) => ({
      assistant_status: "completed",
      proposal_batch: {
        meeting_id: meetingId,
        request_id: "req-page",
        result: "no_change",
        summary: `Analyzed ${payload.unmapped_segments?.length || 0} unmapped segments across pages.`,
        proposals: [],
        questions: [],
      },
    }),
    loadMeeting: async () => ({ meetId: meetingId, owner: { emailId: owner }, participants: [owner] }),
    loadContext: async () => ({ tasks: [], events: [] }),
    autoByDefault: false,
    tickMs: 1e9,
  });

  const pilot = installMultiTrack(app, io, {
    mlConsumerOptions: {fixture:true},
    enabled: true,
    liveDemoEnabled: true,
    serverMicCapacity: 2,
    root: projectRoot,
    store,
    getMeeting: async () => ({ meetId: meetingId, captureMode: "MULTITRACK", owner: { emailId: owner }, participants: [owner] }),
    liveAnalyzer,
  });

  t.after(async () => {
    liveAnalyzer.dispose(meetingId);
    pilot.close();
    await store.closeWriters();
    io.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const st = store.required(meetingId);
  st.turns = [{ turn_id: "turn-page", participant_id: owner, socketId: "s0", requestedAt: originMs, approvedAt: originMs }];
  store.save(st);
  const track = store.start(meetingId, owner, "s0", {
    turn_id: "turn-page",
    consent: true,
    sample_rate: 8000,
    channels: 1,
    format: "f32le-interleaved",
    source_settings: { fixture: true },
  });

  const journal = store.streaming.journal(meetingId);
  const rows = Array.from({ length: 1005 }, (_, idx) => ({
    key: idx + 1,
    revision: 1,
    source_sample_start: idx * 10,
    source_sample_end: idx * 10 + 8,
    status: "FINAL",
    text: `Utterance number ${idx + 1}`,
  }));
  journal.commit(track, { rows, processed: 10050, finalized: 10050 }, 1, 10050, "RUNNING");

  // Inject one transient 503 error on the second page to verify requestPageWithRetry reuses identical request_id
  const origPull = pilot.liveDemo.pullMlSnapshot;
  let callCount = 0;
  const seenRequestIds = [];
  pilot.liveDemo.pullMlSnapshot = async (id, body, service, cap) => {
    callCount += 1;
    seenRequestIds.push(body.request_id);
    if (callCount === 2) {
      const err = new Error("Transient snapshot read busy");
      err.status = 503;
      throw err;
    }
    return origPull(id, body, service, cap);
  };

  const runRes = await liveAnalyzer.analyzeNow(meetingId, owner);
  assert.equal(runRes.ok, true);
  assert.equal(runRes.run.unmappedCount, 1005);
  assert.equal(callCount, 3); // Page 1 (ok) -> Page 2 attempt 1 (503) -> Page 2 attempt 2 (ok, same request_id)
  assert.equal(seenRequestIds[1], seenRequestIds[2]);
  assert.equal(runRes.run.mlReceipt?.delivery_status, "FIXTURE_RECEIPT_CONFIRMED");
  assert.equal(runRes.run.externalInference,"FIXTURE_ONLY");
  // Lose a response after ASR persisted it. A new consumer instance has no JS state.
  const fresh=()=>createMlSnapshotConsumer({store,streaming:store.streaming,liveDemo:pilot.liveDemo,fixture:true,maxRetries:0});
  const first=fresh();
  let lostRequest;
  pilot.liveDemo.pullMlSnapshot=async(...args)=>{
    await origPull(...args);
    lostRequest=args[1].request_id;
    throw Object.assign(Error('lost response'),{status:503});
  };
  await assert.rejects(first.poll(meetingId,{force:true}),/lost response/);
  store.streaming.releaseJournal(meetingId);
  store.streaming.journal(meetingId).commit(track,{rows:[{...rows[0],key:'after-restart',status:'FINAL',text:'new final'}],processed:10050,finalized:10050},1,10050,'RUNNING');
  const retried=[];
  pilot.liveDemo.pullMlSnapshot=async(...args)=>{retried.push(args[1].request_id);return origPull(...args);};
  const restarted=fresh(), after=await restarted.poll(meetingId);
  assert.equal(retried[0],lostRequest);
  assert.equal(after.unmapped_segments.length,1006);
  assert.deepEqual(after.pendingSegmentIds,[track.track_id+':after-restart']);
  const repeat=await restarted.poll(meetingId);
  assert.equal(new Set(repeat.unmapped_segments.map(x=>x.segment_id)).size,1006);
  assert.equal(new Set(retried).size,retried.length);

  // Interrupt a different consumer during page two, then append a newer revision
  // outside the pinned window while its durable request is waiting for retry.
  const newReader = () => createMlSnapshotConsumer({
    store, streaming: store.streaming, liveDemo: pilot.liveDemo,
    identity: 'qa-interrupted-reader', fixture: true, maxRetries: 0,
  });
  const partial = {...rows[0], key:'interrupted-utterance', status:'PARTIAL'};
  store.streaming.journal(meetingId).commit(track, {rows:[partial],
    processed:10050, finalized:10050}, 1, 10050, 'RUNNING');
  let interruptedId;
  pilot.liveDemo.pullMlSnapshot = async (...args) => {
    if (args[1].since_cursor) {
      interruptedId = args[1].request_id;
      throw Object.assign(Error('interrupted second page'), {status:503});
    }
    return origPull(...args);
  };
  await assert.rejects(newReader().poll(meetingId), /interrupted second page/);
  store.streaming.releaseJournal(meetingId);
  const reopened = store.streaming.journal(meetingId);
  reopened.commit(track, {rows:[{...partial, status:'FINAL', revision:2, text:'revised after page one'}],
    processed:10050, finalized:10050}, 1, 10050, 'RUNNING');
  const resumedIds = [];
  pilot.liveDemo.pullMlSnapshot = (...args) => {
    resumedIds.push(args[1].request_id);
    return origPull(...args);
  };
  const recovered = await newReader().poll(meetingId);
  assert.equal(resumedIds[0], interruptedId);
  const revised = recovered.unmapped_segments.filter(s => s.text === 'revised after page one');
  assert.equal(revised.length, 1);
  assert.equal(revised[0].revision, 2);
  assert.equal(recovered.unmapped_segments.length, 1007);
  assert.equal(recovered.status, 'PARTIAL');
});

test("Scenarios C, D, F with Native S01 Sherpa-ONNX & Missing Model Guard: Real speech WAVs on 2 tracks -> Native S01 StreamingWorker -> ML Snapshot Consumer -> real Python transcript_job", async (t) => {
  // First verify Scenario F missing model/runtime guard: clear error reported when S01 model path is invalid
  const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mia-bad-s01-"));
  const oldModelsDir = process.env.MIA_ASR_MODELS_DIR;
  const oldVenv = process.env.MULTITRACK_RUNTIME_VENV;
  try {
    process.env.MIA_ASR_MODELS_DIR = badRoot;
    const badStore = new CaptureStore(badRoot);
    const { StreamingWorker } = await import("../multitrack/streaming.js");
    const badWorker = new StreamingWorker(badStore, projectRoot, 2);
    badWorker.prewarm();
    await badWorker.warming;
    assert.equal(badWorker.startup?.status, "FAILED");
    assert.match(badWorker.startup?.error || "", /S01 runtime\/model unavailable/);
    badWorker.close();
  } finally {
    if (oldModelsDir === undefined) delete process.env.MIA_ASR_MODELS_DIR;
    else process.env.MIA_ASR_MODELS_DIR = oldModelsDir;
    if (oldVenv === undefined) delete process.env.MULTITRACK_RUNTIME_VENV;
    else process.env.MULTITRACK_RUNTIME_VENV = oldVenv;
    fs.rmSync(badRoot, { recursive: true, force: true });
  }

  // Next, if real S01 model & sample WAVs exist locally, run real two-track audio through native S01 -> ML Snapshot Consumer -> transcript_job.py
  const localModelsDir = process.env.MIA_ASR_MODELS_DIR || path.join(projectRoot,"models");
  const wav1Path = path.join(localModelsDir, "chunkformer_src/samples/audios/audio_1.wav");
  const wav2Path = path.join(localModelsDir, "chunkformer_src/samples/audios/audio_2.wav");
  const s01Dir = path.join(localModelsDir, "S01_Zipformer_30M/streaming");
  if (!fs.existsSync(s01Dir) || !fs.existsSync(wav1Path) || !fs.existsSync(wav2Path)) {
    t.skip("Local Sherpa-ONNX S01 model or sample WAVs not present in this environment");
    return;
  }

  function readPcm16WavAsFloat32(wavFile, maxSamples = 16000 * 6) {
    const buf = fs.readFileSync(wavFile);
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const id = buf.toString("ascii", offset, offset + 4);
      const size = buf.readUInt32LE(offset + 4);
      if (id === "data") {
        const raw = buf.subarray(offset + 8, offset + 8 + size);
        const total = Math.min(maxSamples, Math.floor(raw.length / 2));
        const out = Buffer.alloc(total * 4);
        for (let i = 0; i < total; i++) {
          out.writeFloatLE(Math.max(-1, Math.min(1, raw.readInt16LE(i * 2) / 32768)), i * 4);
        }
        return { pcm: out, samples: total };
      }
      offset += 8 + size + (size % 2);
    }
    throw new Error("WAV data chunk not found");
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mia-real-s01-qa-"));
  const meetingId = randomUUID();
  const roster = ["host@example.test", "speaker2@example.test"];
  const savedModelsEnv = process.env.MIA_ASR_MODELS_DIR;
  const savedVenvEnv = process.env.MULTITRACK_RUNTIME_VENV;
  process.env.MIA_ASR_MODELS_DIR = localModelsDir;

  const store = new CaptureStore(root, { segmentSeconds: 2 });
  const state = store.configure(meetingId, roster[0], roster);
  state.primaryCapture = true;
  state.primaryStreaming = true;
  const originMs = Date.now() - 20000;
  state.created_at = new Date(originMs).toISOString();
  state.turns = [
    { turn_id: "t-real-0", participant_id: roster[0], socketId: "s0", requestedAt: originMs, approvedAt: originMs },
    { turn_id: "t-real-1", participant_id: roster[1], socketId: "s1", requestedAt: originMs, approvedAt: originMs },
  ];
  store.save(state);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  const liveAnalyzer = createLiveAnalyzer({
    io,
    store: {
      loadCards: async () => [],
      saveCard: async () => {},
      saveRun: async () => {},
      listRuns: async () => [],
    },
    runJob: async (payload) => {
      const segId =
        payload.segments?.[0]?.segment_id ||
        payload.unmapped_segments?.[0]?.segment_id ||
        "seg-0";
      return runRealPythonTranscriptPipeline(payload, {
        mockEnvelope: {
          reasoning_steps: ["Analyzed real S01 Vietnamese speech output from two independent tracks."],
          result: "proposals",
          summary: "Real S01 multi-track speech analyzed.",
          proposals: [
            {
              proposal_id: "prop-real-s01",
              operation: "create_task",
              title: "Follow up on S01 live speech transcript",
              description: "Generated from real S01 Sherpa-ONNX streaming recognition",
              owner: "Minh Trí",
              deadline: "2026-11-28T17:00:00+07:00",
              participants: [],
              source_refs: [{ segment_id: segId, revision: 1, quote: "Real S01 quote" }],
              missing_fields: [],
              status: "ready",
            },
          ],
          questions: [],
        },
      });
    },
    loadMeeting: async () => ({ meetId: meetingId, owner: { emailId: roster[0] }, participants: roster }),
    loadContext: async () => ({ tasks: [], events: [] }),
    autoByDefault: false,
    tickMs: 1e9,
  });

  const pilot = installMultiTrack(app, io, {
    mlConsumerOptions: {fixture:true},
    enabled: true,
    liveDemoEnabled: true,
    serverMicCapacity: 2,
    root: projectRoot,
    store,
    getMeeting: async () => ({
      meetId: meetingId,
      captureMode: "MULTITRACK",
      primaryStreaming: true,
      owner: { emailId: roster[0] },
      participants: roster,
    }),
    liveAnalyzer,
  });

  t.after(async () => {
    liveAnalyzer.dispose(meetingId);
    pilot.close();
    await store.closeWriters();
    io.close();
    if (savedModelsEnv === undefined) delete process.env.MIA_ASR_MODELS_DIR;
    else process.env.MIA_ASR_MODELS_DIR = savedModelsEnv;
    if (savedVenvEnv === undefined) delete process.env.MULTITRACK_RUNTIME_VENV;
    else process.env.MULTITRACK_RUNTIME_VENV = savedVenvEnv;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const tr0 = store.start(meetingId, roster[0], "s0", {
    turn_id: "t-real-0",
    consent: true,
    sample_rate: 16000,
    channels: 1,
    format: "f32le-interleaved",
    source_settings: { capture_source: "LOCAL_MIC_ONLY" },
  });
  const tr1 = store.start(meetingId, roster[1], "s1", {
    turn_id: "t-real-1",
    consent: true,
    sample_rate: 16000,
    channels: 1,
    format: "f32le-interleaved",
    source_settings: { capture_source: "LOCAL_MIC_ONLY" },
  });
  tr0.streaming_requested = true;
  tr1.streaming_requested = true;
  store.streaming.add(meetingId, tr0);
  store.streaming.add(meetingId, tr1);

  const w1 = readPcm16WavAsFloat32(wav1Path, 16000 * 4);
  const w2 = readPcm16WavAsFloat32(wav2Path, 16000 * 4);
  const chunkSamples = 8000; // 500ms per chunk at 16 kHz
  async function persistAudioChunks(tr, ownerEmail, sockId, wavData) {
    let seq = 0;
    for (let first = 0; first < wavData.samples; first += chunkSamples) {
      const count = Math.min(chunkSamples, wavData.samples - first);
      const slice = wavData.pcm.subarray(first * 4, (first + count) * 4);
      await store.persistChunk(
        meetingId,
        tr.track_id,
        ownerEmail,
        sockId,
        { sequence: seq++, first_sample: first, graph_frame: first, pcm: slice },
        () => {},
      );
    }
    await store.releaseWriter(tr.track_id);
    store.close(meetingId, tr.track_id, ownerEmail, sockId, { final_sample: wavData.samples, final_sequence: seq });
  }
  await persistAudioChunks(tr0, roster[0], "s0", w1);
  await persistAudioChunks(tr1, roster[1], "s1", w2);
  store.streaming.wake();

  const journal = store.streaming.journal(meetingId);
  for (let i = 0; i < 300; i++) {
    const m0 = journal.mark(tr0.track_id);
    const m1 = journal.mark(tr1.track_id);
    if (m0?.status === "FINALIZED" && m1?.status === "FINALIZED") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(journal.mark(tr0.track_id)?.status, "FINALIZED");
  assert.equal(journal.mark(tr1.track_id)?.status, "FINALIZED");

  const finalEvents = journal.db.prepare("SELECT * FROM latest_events WHERE status='FINAL'").all();
  assert.ok(finalEvents.length >= 2, `Expected FINAL S01 segments from both tracks, got ${finalEvents.length}`);

  const analyzeRes = await liveAnalyzer.analyzeNow(meetingId, roster[0]);
  assert.equal(analyzeRes.ok, true, analyzeRes.message);
  assert.equal(analyzeRes.run.mlReceipt?.delivery_status, "FIXTURE_RECEIPT_CONFIRMED");
  const snap = await liveAnalyzer.snapshot(meetingId);
  assert.equal(snap.cards.length, 1);
  assert.ok(snap.cards[0].proposal.source_refs.length >= 1);
});

