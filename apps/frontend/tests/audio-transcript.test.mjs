import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { acceptTranscript, transcriptRows } from "../src/components/meeting/transcriptState.js";
import { LiveAudioCapture, RETRY_DELAYS_MS } from "../src/hooks/useLiveAudio.js";
import { friendlyAudioError } from "../src/components/meeting/audioErrors.js";
import { setCurrentLanguage } from "../src/i18n/translate.js";

const event = (changes = {}) => ({ type: "transcript_segment", segment: {
  schema_version: "0.1.0", meeting_id: "m", segment_id: "s", sequence: 0, revision: 1,
  start_ms: 20, end_ms: null, speaker_id: null, text: "xin chào", is_final: true, ...changes,
} });
test("revisions upsert, identical/stale replay and final corrections", () => {
  const first = acceptTranscript({}, "m", event());
  assert.equal(acceptTranscript(first, "m", event()), first);
  const next = acceptTranscript(first, "m", event({ revision: 2, text: "xin chào bạn" }));
  assert.equal(transcriptRows(next, "m").length, 1);
  assert.equal(acceptTranscript(next, "m", event()), next);
  assert.throws(() => acceptTranscript(first, "m", event({ text: "conflict" })));
  assert.throws(() => acceptTranscript(first, "m", event({ revision: 2, is_final: false })));
});
test("meeting isolation, nullable fields and time/sequence sorting", () => {
  assert.throws(() => acceptTranscript({}, "other", event()));
  const a = acceptTranscript({}, "m", event());
  const b = acceptTranscript(a, "m", event({ segment_id: "b", start_ms: 10, sequence: 1 }));
  assert.deepEqual(transcriptRows(b, "m").map((s) => s.segment_id), ["b", "s"]);
  assert.deepEqual(transcriptRows(b, "other"), []);
});
function worklet(rate = 16000) {
  const sent = [];
  const context = { AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => sent.push(m) }; } },
    sampleRate: rate, currentFrame: 777, Float32Array,
    registerProcessor: (_, Class) => { context.Class = Class; } };
  vm.runInNewContext(readFileSync(new URL("../public/audio/pcm-capture-worklet.js", import.meta.url), "utf8"), context);
  const processor = new context.Class();
  return { processor, sent, message: (data) => processor.port.onmessage({ data }) };
}
test("irregular quanta preserve exact integer cursor and unpadded final tail", () => {
  const { processor: p, sent, message } = worklet(); message({ type: "start" });
  for (const n of [128, 317, 1024, 131, 73]) p.process([[new Float32Array(n).fill(.25)]]);
  message({ type: "stop" });
  const frames = sent.filter((m) => m.type === "pcm");
  assert.deepEqual(frames.map((m) => [m.first_sample_index, m.pcm.length]), [[0, 1600], [1600, 73]]);
  assert.equal(sent.find((m) => m.type === "started").origin_sample, 777);
  assert.equal(sent.at(-1).samples, 1673);
  p.process([[new Float32Array(1600)]]); assert.equal(sent.filter((m) => m.type === "pcm").length, 2);
});
test("mute is zero PCM with unchanged cursor; credit exhaustion fails explicitly", () => {
  const w = worklet(); w.message({ type: "start" }); w.message({ type: "mute", value: true });
  for (let i = 0; i < 5; i++) w.processor.process([[new Float32Array(1600).fill(.4)]]);
  assert.equal(w.sent.filter((m) => m.type === "pcm").length, 4);
  assert.ok(w.sent.filter((m) => m.type === "pcm").every((m) => m.pcm.every((x) => x === 0)));
  assert.equal(w.sent.at(-1).type, "error");
});
test("worklet rejects non-16k and invalid PCM", () => {
  const wrong = worklet(48000); wrong.message({ type: "start" }); assert.equal(wrong.sent[0].type, "error");
  const w = worklet(); w.message({ type: "start" }); w.processor.process([[new Float32Array([NaN])]]);
  assert.equal(w.sent.at(-1).type, "error");
});

test("worklet clips finite microphone overshoot before transport", () => {
  const w = worklet();
  w.message({ type: "start" });
  const samples = new Float32Array(1600);
  samples.set([1.05, -1.05, 0.25]);
  w.processor.process([[samples]]);
  const frame = w.sent.find((message) => message.type === "pcm");
  assert.deepEqual(Array.from(frame.pcm.subarray(0, 3)), [1, -1, 0.25]);
  assert.ok(w.sent.every((message) => message.type !== "error"));
});
test("missing permission and invalid context rate fail before sending PCM", async () => {
  const states = [], env = { crypto: { randomUUID: () => "clock" } };
  const c = new LiveAudioCapture({}, "m", () => null, (s) => states.push(s), env);
  await assert.rejects(c.start(), /Microphone/); assert.equal(c.phase, "FAILED");
  const d = new LiveAudioCapture({}, "m", () => ({ getAudioTracks: () => [{ readyState: "live" }] }), () => {},
    { ...env, AudioContext: class { sampleRate = 48000; close() {} } });
  await assert.rejects(d.start(), /16000/); assert.equal(d.phase, "FAILED");
});
test("duplicate start is rejected and cleanup never stops WebRTC track", async () => {
  let trackStops = 0, closes = 0;
  const c = new LiveAudioCapture({}, "m", () => ({ getAudioTracks: () => [{ stop: () => trackStops++ }] }), () => {},
    { crypto: { randomUUID: () => "clock" } });
  c.phase = "RUNNING";
  await assert.rejects(c.start());
  c.context = { close: () => closes++ }; c.dispose();
  assert.equal(trackStops, 0); assert.equal(closes, 1);
});

test("capture Start/Stop/Start reuses the live track and clock, then suspension schedules a reconnect", async () => {
  const nodes = [], requests = []; let streamNumber = 0, trackStops = 0, contextCount = 0;
  const track = { readyState: "live", enabled: true, stop: () => trackStops++, addEventListener() {}, removeEventListener() {} };
  class Context {
    constructor() { contextCount++; this.sampleRate = 16000; this.currentTime = 0; this.state = "running"; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    async resume() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    close() { this.state = "closed"; }
  }
  class Worklet {
    constructor() {
      nodes.push(this);
      this.port = { postMessage: (data) => {
        if (data.type === "start") queueMicrotask(() => this.port.onmessage({ data: { type: "started", origin_sample: nodes.length*32000, sample_rate: 16000 } }));
        if (data.type === "stop") queueMicrotask(() => this.port.onmessage({ data: { type: "stopped" } }));
      } };
    }
    connect() {} disconnect() {}
  }
  const socket = { emit() {}, timeout: () => ({ emit: (event, payload, cb) => {
    requests.push({ event, payload });
    cb(null, { type: { "audio:start": "START_READY", "audio:begin": "BEGIN_ACK", "audio:stop": "STOPPED", "audio:frame": "AUDIO_ACK" }[event],
      stream_id: event === "audio:start" ? `stream-${++streamNumber}` : payload.stream_id,
      sequence: payload.sequence, received_samples: payload.first_sample_index + (payload.pcm?.byteLength || 0)/4 });
  } }) };
  const c = new LiveAudioCapture(socket, "m", () => ({ getAudioTracks: () => [track] }), () => {},
    { crypto: { randomUUID: () => "clock" }, AudioContext: Context, AudioWorkletNode: Worklet, MediaStream: class {} });
  await c.start(); await new Promise((r) => setImmediate(r));
  assert.equal(c.phase, "RUNNING"); const first = c.streamId;
  nodes[0].port.onmessage({ data: { type: "pcm", first_sample_index: 0, pcm: new Float32Array([.25, -.5]) } });
  await new Promise((r) => setImmediate(r));
  const sentFrame = requests.find((r) => r.event === "audio:frame").payload;
  assert.equal(new DataView(sentFrame.pcm).getFloat32(4, true), -.5);
  assert.equal(c.pending.size, 0);
  c.setMuted(true); await c.stop(); assert.equal(c.phase, "STOPPED");
  c.context.currentTime = 4;
  await c.start(); await new Promise((r) => setImmediate(r));
  assert.notEqual(c.streamId, first); assert.equal(contextCount, 1); assert.equal(trackStops, 0);
  assert.deepEqual(requests.filter((r) => r.event === "audio:begin").map((r) => r.payload.offset_sample), [32000, 64000]);
  c.context.state = "suspended"; c.context.onstatechange();
  assert.equal(c.phase, "RECONNECTING"); await assert.rejects(c.start()); c.dispose();
});

function harness({ startReply = () => ({ type: "START_READY" }) } = {}) {
  const nodes = [], requests = [], timers = [], states = [];
  let streamNumber = 0, contexts = 0, clocks = 0;
  const track = { readyState: "live", enabled: true, addEventListener() {}, removeEventListener() {} };
  class Context {
    constructor() { contexts++; this.sampleRate = 16000; this.currentTime = 0; this.state = "running"; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
    async resume() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    close() { this.state = "closed"; }
  }
  class Worklet {
    constructor() {
      nodes.push(this); this.messages = [];
      this.port = { postMessage: (data) => {
        this.messages.push(data);
        if (data.type === "start") queueMicrotask(() => this.port.onmessage({ data: { type: "started", origin_sample: 0, sample_rate: 16000 } }));
      } };
    }
    connect() {} disconnect() {}
  }
  const socket = { emitted: [], emit(...args) { this.emitted.push(args); }, timeout: () => ({ emit: (event, payload, cb) => {
    requests.push({ event, payload });
    const base = event === "audio:start" ? startReply(requests.filter((r) => r.event === event).length) : { type: { "audio:begin": "BEGIN_ACK" }[event] };
    cb(null, { stream_id: event === "audio:start" ? `stream-${++streamNumber}` : payload.stream_id, ...base });
  } }) };
  const env = { crypto: { randomUUID: () => `clock-${++clocks}` }, AudioContext: Context, AudioWorkletNode: Worklet,
    MediaStream: class {}, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} };
  const capture = new LiveAudioCapture(socket, "m", () => ({ getAudioTracks: () => [track] }), (s) => states.push(s), env);
  const settle = () => new Promise((r) => setImmediate(r));
  return { capture, nodes, requests, timers, states, socket, settle, contexts: () => contexts };
}

test("mid-meeting failure reconnects with a new audio clock and the server buffer size as credits", async () => {
  const h = harness(), c = h.capture;
  c.bufferFrames = 40;
  await c.start(); await h.settle();
  assert.equal(c.phase, "RUNNING");
  assert.equal(h.nodes[0].messages.find((m) => m.type === "start").credits, 40);
  h.nodes[0].port.onmessage({ data: { type: "error", message: "Capture overrun: no PCM credit" } });
  assert.equal(c.phase, "RECONNECTING");
  assert.ok(h.socket.emitted.some(([name]) => name === "audio:abort"));
  const retry = h.timers.find((t) => t.ms === 1000);
  await retry.fn(); await h.settle();
  assert.equal(c.phase, "RUNNING"); assert.equal(c.restarts, 1); assert.equal(h.contexts(), 2);
  const clocks = h.requests.filter((r) => r.event === "audio:start").map((r) => r.payload.clock_id);
  assert.deepEqual(clocks, ["clock-1", "clock-2"]);
  assert.equal(h.states.filter((s) => s.phase === "STARTING").length, 1, "reconnect keeps showing RECONNECTING");
  c.dispose();
});

test("reconnect gives up after the retry budget and fatal errors never retry", async () => {
  const h = harness({ startReply: (n) => (n === 1 ? { type: "START_READY" } : { type: "FAILED", message: "ASR capacity occupied" }) });
  const c = h.capture;
  await c.start(); await h.settle();
  c.fail("Internal ASR disconnected");
  for (let i = 0; i < RETRY_DELAYS_MS.length; i++) {
    assert.equal(c.phase, "RECONNECTING");
    await h.timers.at(-1).fn(); await h.settle();
  }
  assert.equal(c.phase, "FAILED"); assert.match(h.states.at(-1).error, /capacity/);
  assert.deepEqual(h.timers.map((t) => t.ms).filter((ms) => ms !== 20000), RETRY_DELAYS_MS);

  const f = harness(); await f.capture.start(); await f.settle();
  f.capture.fail("Microphone track ended");
  assert.equal(f.capture.phase, "FAILED");
  assert.equal(f.timers.filter((t) => t.ms !== 20000).length, 0);
});

test("stop while reconnecting cancels the retry; Start works again after FAILED", async () => {
  const h = harness(), c = h.capture;
  await c.start(); await h.settle();
  c.fail("Internal ASR disconnected");
  await c.stop();
  assert.equal(c.phase, "STOPPED");
  c.fail("Python ASR failure");
  assert.equal(c.phase, "FAILED", "a stopped capture does not auto-restart");
  await c.start(); await h.settle();
  assert.equal(c.phase, "RUNNING");
  c.dispose();
});

test("worklet credits follow the start message and default to 4", () => {
  const w = worklet(); w.message({ type: "start", credits: 6 });
  for (let i = 0; i < 7; i++) w.processor.process([[new Float32Array(1600)]]);
  assert.equal(w.sent.filter((m) => m.type === "pcm").length, 6); assert.equal(w.sent.at(-1).type, "error");
  w.message({ type: "credit" });
  assert.equal(w.processor.credits, 1);
});

test("ASR errors are friendly, English by default and Vietnamese when selected", () => {
  assert.match(friendlyAudioError("Capture overrun: no PCM credit"), /can't keep up/);
  assert.match(friendlyAudioError("Python AUDIO_ACK timeout; consumption uncertain"), /too slowly/);
  assert.match(friendlyAudioError("Microphone track ended"), /microphone/);
  assert.match(friendlyAudioError("Meeting already has an ASR producer"), /Someone else/);
  setCurrentLanguage("vi");
  assert.match(friendlyAudioError("Capture overrun: no PCM credit"), /không kịp/);
  setCurrentLanguage("en");
  assert.equal(friendlyAudioError(""), "");
  assert.match(friendlyAudioError("weird"), /error/);
});

for (const outcome of ["ready", "timeout", "missing-model"]) {
  test(`STARTING creates no microphone sender before START_READY (${outcome})`, async () => {
    let startupReply, sourceCount = 0, workletCount = 0, closed = 0;
    const requests = [];
    const socket = { emit() {}, timeout: () => ({ emit: (name, payload, reply) => {
      requests.push(name);
      if (name === "audio:start") startupReply = reply;
    } }) };
    class Context {
      sampleRate = 16000; state = "running"; currentTime = 0;
      audioWorklet = { addModule: async () => {} };
      async resume() {}
      close() { closed++; this.state = "closed"; }
      createMediaStreamSource() { sourceCount++; return { connect() {}, disconnect() {} }; }
    }
    class Worklet {
      constructor() { workletCount++; this.port = { postMessage() {} }; }
      connect() {} disconnect() {}
    }
    const track = { readyState: "live", enabled: true, addEventListener() {}, removeEventListener() {} };
    const capture = new LiveAudioCapture(socket, "m", () => ({ getAudioTracks: () => [track] }), () => {},
      { crypto: { randomUUID: () => "clock" }, AudioContext: Context, AudioWorkletNode: Worklet, MediaStream: class {} });
    const operation = capture.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(capture.phase, "STARTING");
    assert.equal(sourceCount, 0); assert.equal(workletCount, 0);
    assert.deepEqual(requests, ["audio:start"]);
    if (outcome === "ready") {
      startupReply(null, { type: "START_READY", stream_id: "ready-stream" });
      await operation;
      assert.equal(sourceCount, 1); assert.equal(workletCount, 1);
      capture.dispose();
    } else {
      startupReply(outcome === "timeout" ? Error("timeout") : null,
        { type: "FAILED", message: outcome });
      await assert.rejects(operation, new RegExp(outcome));
      assert.equal(capture.phase, "FAILED");
      assert.equal(sourceCount, 0); assert.equal(workletCount, 0); assert.equal(closed, 1);
    }
  });
}
