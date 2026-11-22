import test from "node:test";
import assert from "node:assert/strict";
import { createAudioRelay, encodeFrame } from "../websocket/audioHandlers.js";

class WS {
  static instances = [];
  constructor() { this.handlers = {}; this.sent = []; WS.instances.push(this); }
  addEventListener(event, cb) { this.handlers[event] = cb; }
  send(data) { this.sent.push(data); }
  close() { this.handlers.close?.(); }
  fire(type, message) { this.handlers[type]?.(type === "message" ? { data: JSON.stringify(message) } : {}); }
}
function setup(timeoutMs = 1000, options = {}) {
  const emitted = [], handlers = {}, replies = [];
  const socket = { id: "owner", connected: true, request: { session: { user: { emailId: "test@example.test" } } },
    data: { meetingRoom: "meeting:m" }, rooms: new Set(["meeting:m"]),
    on: (event, fn) => { handlers[event] = fn; }, emit: (...args) => emitted.push(args) };
  const relay = createAudioRelay({ to: (room) => ({ emit: (...args) => emitted.push([room, ...args]) }) },
    { enabled: true, url: "ws://127.0.0.1:8001/api/internal/live-audio", secret: "s".repeat(32), timeoutMs, bufferFrames: options.bufferFrames },
    { WebSocketClass: WS, log: () => {}, now: options.now });
  const cleanup = relay.register(socket);
  const fire = (event, req) => handlers[event](req, (r) => replies.push(r));
  const start = () => {
    fire("audio:start", { meeting_id: "m", offset_sample: 0, clock_id: "clock" });
    const stream = relay.active.get("m"), ws = WS.instances.at(-1);
    ws.fire("open"); ws.fire("message", { type: "START_READY", stream_id: stream.id });
    fire("audio:begin", { meeting_id: "m", stream_id: stream.id, offset_sample: 0 });
    ws.fire("message", { type: "BEGIN_ACK", stream_id: stream.id });
    return { stream, ws };
  };
  return { socket, relay, fire, start, replies, cleanup, emitted };
}
const frame = (id, sequence = 0, first = sequence * 1600) => ({ meeting_id: "m", stream_id: id,
  sequence, first_sample_index: first, pcm: Buffer.alloc(6400) });
test("PCM encoding rejects NaN, size and cursor errors", () => {
  assert.equal(encodeFrame(frame("s")).length, 6416);
  for (const pcm of [Buffer.alloc(0), Buffer.alloc(6404), Buffer.alloc(3)]) assert.throws(() => encodeFrame({ ...frame("s"), pcm }));
  const pcm = Buffer.alloc(4); pcm.writeFloatLE(NaN); assert.throws(() => encodeFrame({ ...frame("s"), pcm }));
  assert.throws(() => encodeFrame({ ...frame("s"), sequence: -1 }));
});
test("authentication and cross-room membership precede internal connection", () => {
  const e = setup(); e.socket.request.session = {};
  e.fire("audio:start", { meeting_id: "m" }); assert.equal(e.relay.active.size, 0);
  e.fire("audio:start", { meeting_id: "other" }); assert.equal(e.replies.at(-1).type, "FAILED");
});
test("one producer, Python-owned ACK, exact duplicate and conflicting duplicate", () => {
  const e = setup(), { stream: s, ws } = e.start();
  e.fire("audio:start", { meeting_id: "m", clock_id: "clock", offset_sample: 0 });
  assert.equal(e.replies.at(-1).type, "FAILED");
  const n = e.replies.length; e.fire("audio:frame", frame(s.id)); assert.equal(e.replies.length, n);
  ws.fire("message", { type: "AUDIO_ACK", stream_id: s.id, sequence: 0, received_samples: 1600 });
  assert.equal(e.replies.at(-1).type, "AUDIO_ACK");
  const sent = ws.sent.length; e.fire("audio:frame", frame(s.id)); assert.equal(ws.sent.length, sent);
  const bad = frame(s.id); bad.pcm.writeFloatLE(.2); e.fire("audio:frame", bad);
  assert.equal(e.relay.active.size, 0); assert.equal(s.clock.failed, true);
});
test("gap, overflow and disconnect fail the stream and mark the clock for resume", () => {
  for (const mode of ["gap", "overflow", "disconnect"]) {
    const e = setup(), { stream: s } = e.start();
    if (mode === "gap") e.fire("audio:frame", frame(s.id, 1));
    if (mode === "overflow") for (let i = 0; i <= e.relay.bufferFrames; i++) e.fire("audio:frame", frame(s.id, i));
    if (mode !== "disconnect") assert.equal(e.relay.active.size, 0, mode);
    e.cleanup(); assert.equal(s.clock.failed, true); assert.equal(e.relay.active.size, 0);
  }
});
test("Start/Stop/Start allocates unique streams and preserves meeting sequence", () => {
  const e = setup(), { stream: s, ws } = e.start();
  e.fire("audio:stop", { meeting_id: "m", stream_id: s.id });
  ws.fire("message", { type: "STOPPED", stream_id: s.id, received_samples: 0, end_sample: 0, next_sequence: 2 });
  assert.equal(e.replies.at(-1).delivery, "ui_processed");
  const next = e.start(); assert.notEqual(next.stream.id, s.id);
  assert.equal(JSON.parse(next.ws.sent[0]).sequence_offset, 2); e.cleanup();
});
test("ACK timeout resolves pending callers as failure", async () => {
  const e = setup(100), { stream: s } = e.start();
  e.fire("audio:frame", frame(s.id)); await new Promise((r) => setTimeout(r, 140));
  assert.equal(e.replies.at(-1).type, "FAILED"); assert.match(e.replies.at(-1).message, /timeout/);
});
test("internal untrusted plaintext remote is rejected", () => {
  assert.throws(() => createAudioRelay({}, { enabled: true, url: "ws://untrusted.test/x", secret: "s".repeat(32), timeoutMs: 1000 }));
});

test("final relay waits for the authorized UI ACK and isolates another room", () => {
  const e = setup(), { stream: s, ws } = e.start();
  const segment = { schema_version: "0.1.0", meeting_id: "m", segment_id: `${s.id}-seg-1`,
    sequence: 1, revision: 1, start_ms: 0, end_ms: null, speaker_id: null, text: "fixture", is_final: true };
  ws.fire("message", { type: "transcript_segment", stream_id: s.id, event_id: "e1", segment });
  assert.equal(s.outbox.size, 1);
  e.fire("audio:ui-ack", { meeting_id: "other", stream_id: s.id, event_id: "e1" });
  assert.equal(s.outbox.size, 1);
  e.fire("audio:stop", { meeting_id: "m", stream_id: s.id });
  ws.fire("message", { type: "STOPPED", stream_id: s.id, received_samples: 0, end_sample: 0, next_sequence: 2 });
  assert.ok(e.relay.active.has("m"));
  e.fire("audio:ui-ack", { meeting_id: "m", stream_id: s.id, event_id: "e1" });
  assert.equal(e.replies.at(-1).delivery, "ui_processed"); assert.equal(e.relay.active.size, 0);
});

const segmentEvent = (s, i, extra = {}) => ({ type: "transcript_segment", stream_id: s.id, event_id: `e${i}`,
  segment: { schema_version: "0.1.0", meeting_id: "m", segment_id: `${s.id}-seg-${i}`, sequence: i,
    revision: 1, start_ms: i, end_ms: null, speaker_id: null, text: "fixture", is_final: true, ...extra } });
const ack = (s, sequence) => ({ type: "AUDIO_ACK", stream_id: s.id, sequence, received_samples: (sequence + 1) * 1600 });
const pcmSent = (ws) => ws.sent.filter((x) => Buffer.isBuffer(x));

test("slow UI never kills ASR: outbox saturation and UI ACK timeout are only counted", async () => {
  const e = setup(100), { stream: s, ws } = e.start();
  for (let i = 0; i < 65; i++) ws.fire("message", segmentEvent(s, i));
  assert.ok(e.relay.active.has("m")); assert.equal(s.clock.failed, false);
  assert.equal(s.outbox.size, 64); assert.equal(s.uiAckLate, 1);
  await new Promise((r) => setTimeout(r, 140));
  assert.ok(e.relay.active.has("m")); assert.equal(s.outbox.size, 0); assert.equal(s.uiAckLate, 65);
  e.cleanup();
});

test("Node buffers frames while Python is busy and keeps at most 4 un-ACKed", () => {
  const e = setup(1000, { bufferFrames: 12 }), { stream: s, ws } = e.start();
  for (let i = 0; i < 12; i++) e.fire("audio:frame", frame(s.id, i));
  assert.ok(e.relay.active.has("m"));
  assert.equal(pcmSent(ws).length, 4); assert.equal(s.queue.length, 8); assert.equal(e.replies.length, 2);
  ws.fire("message", ack(s, 0));
  assert.equal(pcmSent(ws).length, 5); assert.equal(e.replies.at(-1).sequence, 0);
  assert.equal(s.maxBuffered, 12);
  e.fire("audio:frame", frame(s.id, 12));
  assert.ok(e.relay.active.has("m"), "one slot freed by the ACK");
  e.fire("audio:frame", frame(s.id, 13));
  assert.equal(e.relay.active.size, 0); assert.match(e.replies.at(-1).message, /buffer overflow/);
});

test("config advertises the buffer size and clamps it", () => {
  const e = setup(1000, { bufferFrames: 9999 });
  const config = e.emitted.find(([name]) => name === "audio:config")[1];
  assert.equal(config.buffer_frames, 300); assert.equal(e.relay.bufferFrames, 300);
});

test("a failed stream can resume: timeline continues by wall clock, sequence after last segment", () => {
  let t = 1_000_000;
  const e = setup(1000, { now: () => t }), { stream: s, ws } = e.start();
  e.fire("audio:frame", frame(s.id, 0)); ws.fire("message", ack(s, 0));
  ws.fire("message", segmentEvent(s, 7));
  assert.equal(s.clock.end, 1600);
  e.fire("audio:abort", { meeting_id: "m", stream_id: s.id });
  assert.equal(s.clock.failed, true); assert.equal(e.relay.active.size, 0);
  t += 2000; // 2 s later, from a new browser clock that restarted at 0
  e.fire("audio:start", { meeting_id: "m", offset_sample: 0, clock_id: "new-clock" });
  const next = e.relay.active.get("m"), nextWs = WS.instances.at(-1);
  nextWs.fire("open");
  const start = JSON.parse(nextWs.sent[0]);
  assert.equal(start.offset_sample, 1600 + 2000 * 16); assert.equal(start.sequence_offset, 8);
  assert.equal(next.clock.failed, false); assert.equal(next.clock.resumes, 1);
  nextWs.fire("message", { type: "START_READY", stream_id: next.id });
  e.fire("audio:begin", { meeting_id: "m", stream_id: next.id, offset_sample: 160 });
  assert.equal(JSON.parse(nextWs.sent.at(-1)).offset_sample, 1600 + 32000 + 160);
  e.cleanup();
});

test("same browser clock keeps exact sample alignment across clean Start/Stop/Start", () => {
  let t = 5000;
  const e = setup(1000, { now: () => t }), { stream: s, ws } = e.start();
  e.fire("audio:stop", { meeting_id: "m", stream_id: s.id });
  ws.fire("message", { type: "STOPPED", stream_id: s.id, received_samples: 0, end_sample: 0, next_sequence: 0 });
  t += 60_000;
  e.fire("audio:start", { meeting_id: "m", offset_sample: 48000, clock_id: "clock" });
  const ws2 = WS.instances.at(-1); ws2.fire("open");
  assert.equal(JSON.parse(ws2.sent[0]).offset_sample, 48000);
  e.cleanup();
});

test("another participant can take over after the producer left", () => {
  const e = setup(), { stream: s } = e.start();
  e.cleanup(); assert.equal(s.clock.failed, true);
  const handlers = {}, replies = [];
  const other = { id: "other", connected: true, request: { session: { user: { emailId: "b@example.test" } } },
    data: { meetingRoom: "meeting:m" }, rooms: new Set(["meeting:m"]),
    on: (event, fn) => { handlers[event] = fn; }, emit() {} };
  e.relay.register(other);
  handlers["audio:start"]({ meeting_id: "m", offset_sample: 0, clock_id: "b-clock" }, (r) => replies.push(r));
  assert.equal(e.relay.active.get("m").socket, other); assert.equal(replies.length, 0);
});

test("stats report ACK latency, buffering and transcript lag", () => {
  let t = 0;
  const e = setup(1000, { now: () => t }), { stream: s, ws } = e.start();
  for (let i = 0; i < 3; i++) e.fire("audio:frame", frame(s.id, i));
  t = 250; ws.fire("message", ack(s, 0));
  t = 400; ws.fire("message", ack(s, 1)); ws.fire("message", ack(s, 2));
  ws.fire("message", segmentEvent(s, 1, { start_ms: 0, end_ms: 100 }));
  const stats = e.relay.snapshot(s);
  assert.deepEqual([stats.ack_ms.p50, stats.ack_ms.max], [400, 400]);
  assert.equal(stats.ack_ms.n, 3); assert.equal(stats.frames, 3); assert.equal(stats.max_buffered, 3);
  assert.equal(stats.lag_ms.max, 300 - 100); // 4800 samples heard = 300 ms; segment ended at 100 ms
  e.fire("audio:abort", { meeting_id: "m", stream_id: s.id });
  assert.equal(e.relay.failures.get("Capture aborted by client"), 1);
  assert.ok(e.emitted.some(([name, body]) => name === "audio:error" && body.recoverable));
});

test("client-side failure drains Python gracefully: wait ACKs, STOP, relay final text, then close", () => {
  const e = setup(1000, { bufferFrames: 6 }), { stream: s, ws } = e.start();
  ws.readyState = 1; let closed = 0; ws.close = () => { closed++; };
  for (let i = 0; i < 3; i++) e.fire("audio:frame", frame(s.id, i));
  e.fire("audio:abort", { meeting_id: "m", stream_id: s.id });
  assert.equal(e.relay.active.size, 0); assert.equal(closed, 0);
  const controls = () => ws.sent.filter((x) => typeof x === "string").map((x) => JSON.parse(x).type);
  ws.fire("message", ack(s, 0)); ws.fire("message", ack(s, 1));
  assert.ok(!controls().includes("STOP"), "STOP waits for every in-flight ACK");
  ws.fire("message", ack(s, 2));
  assert.equal(controls().filter((t) => t === "STOP").length, 1);
  ws.fire("message", segmentEvent(s, 9));
  assert.ok(e.emitted.some(([room, name]) => room === "protected:meeting:m" && name === "audio:transcript"));
  assert.equal(controls().at(-1), "TRANSCRIPT_RELAY_ACK");
  ws.fire("message", { type: "STOPPED", stream_id: s.id });
  assert.equal(closed, 1);
});

test("Python-side failures still close immediately", () => {
  const e = setup(), { stream: s, ws } = e.start();
  ws.readyState = 1; let closed = 0; ws.close = () => { closed++; };
  ws.fire("message", { type: "FAILED", stream_id: s.id, message: "boom" });
  assert.equal(closed, 1); assert.equal(e.relay.active.size, 0);
});
