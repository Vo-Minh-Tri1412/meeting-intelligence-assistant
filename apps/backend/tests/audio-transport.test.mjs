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
function setup(timeoutMs = 1000) {
  const emitted = [], handlers = {}, replies = [];
  const socket = { id: "owner", connected: true, request: { session: { user: { emailId: "test@example.test" } } },
    data: { meetingRoom: "meeting:m" }, rooms: new Set(["meeting:m"]),
    on: (event, fn) => { handlers[event] = fn; }, emit: (...args) => emitted.push(args) };
  const relay = createAudioRelay({ to: (room) => ({ emit: (...args) => emitted.push([room, ...args]) }) },
    { enabled: true, url: "ws://127.0.0.1:8001/api/internal/live-audio", secret: "s".repeat(32), timeoutMs }, { WebSocketClass: WS });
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
test("gap, overflow and disconnect poison timeline instead of replay", () => {
  for (const mode of ["gap", "overflow", "disconnect"]) {
    const e = setup(), { stream: s } = e.start();
    if (mode === "gap") e.fire("audio:frame", frame(s.id, 1));
    if (mode === "overflow") for (let i = 0; i < 5; i++) e.fire("audio:frame", frame(s.id, i));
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

test("transcript outbox saturation fails explicitly", () => {
  const e = setup(), { stream: s, ws } = e.start();
  for (let i = 0; i < 65; i++) ws.fire("message", { type: "transcript_segment", stream_id: s.id, event_id: `e${i}`,
    segment: { schema_version: "0.1.0", meeting_id: "m", segment_id: `${s.id}-seg-${i}`, sequence: i,
      revision: 1, start_ms: i, end_ms: null, speaker_id: null, text: "fixture", is_final: true } });
  assert.equal(e.relay.active.size, 0); assert.equal(s.clock.failed, true);
});
