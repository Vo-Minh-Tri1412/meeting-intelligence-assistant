import { randomUUID, createHash } from "node:crypto";

// Python's ingress queue holds 4 frames, so at most 4 frames are ever un-ACKed on the wire.
export const PYTHON_IN_FLIGHT = 4;
const SAMPLES_PER_MS = 16;
const SAMPLE_CAP = 200;

const OPEN = 1; // WebSocket.OPEN
const integer = (x) => Number.isSafeInteger(x) && x >= 0;
const validSegment = (segment, meeting, streamId) => Boolean(segment) && segment.meeting_id === meeting
  && segment.segment_id?.startsWith(`${streamId}-`)
  && integer(segment.sequence) && integer(segment.start_ms)
  && Number.isInteger(segment.revision) && segment.revision >= 1
  && typeof segment.text === "string" && Boolean(segment.text.trim())
  && segment.schema_version === "0.1.0" && typeof segment.is_final === "boolean"
  && (segment.end_ms === null || (integer(segment.end_ms) && segment.end_ms >= segment.start_ms))
  && segment.speaker_id === null;
export function encodeFrame(frame) {
  const { sequence, first_sample_index: first, pcm } = frame || {};
  if (!integer(sequence) || sequence > 0xffffffff || !integer(first) || !Buffer.isBuffer(pcm)
      || pcm.length < 4 || pcm.length > 6400 || pcm.length % 4) throw Error("Invalid PCM frame");
  for (let i = 0; i < pcm.length; i += 4) {
    const value = pcm.readFloatLE(i);
    if (!Number.isFinite(value) || Math.abs(value) > 1) throw Error("Invalid PCM value");
  }
  const header = Buffer.alloc(16);
  header.writeUInt32LE(sequence); header.writeBigUInt64LE(BigInt(first), 4);
  header.writeUInt32LE(pcm.length / 4, 12);
  return Buffer.concat([header, pcm]);
}

/** p50/p95/max of a list of numbers (null when empty). */
export function summarize(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.round(q * (sorted.length - 1)))];
  return { p50: at(0.5), p95: at(0.95), max: sorted.at(-1), n: sorted.length };
}
const pushSample = (list, value) => { list.push(value); if (list.length > SAMPLE_CAP) list.shift(); };

export function clampBufferFrames(value) {
  return Number.isInteger(value) ? Math.min(300, Math.max(PYTHON_IN_FLIGHT, value)) : 40;
}

export function createAudioRelay(io, config, {
  WebSocketClass = globalThis.WebSocket, onTranscript = null,
  now = Date.now, log = (line) => console.info(line), statsIntervalMs = 2000,
} = {}) {
  const active = new Map(), clocks = new Map(), failures = new Map();
  const bufferFrames = clampBufferFrames(config.bufferFrames);
  if (config.enabled) {
    const url = new URL(config.url);
    if (!WebSocketClass || config.secret.length < 32 || !Number.isFinite(config.timeoutMs)
        || config.timeoutMs < 100 || config.timeoutMs > 120000
        || !["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.search
        || (url.protocol === "ws:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) {
      throw Error("Invalid internal live audio configuration; use loopback or trusted TLS");
    }
  }
  const userOf = (socket) => socket.request.session?.user?.emailId;
  const member = (socket, meeting) => config.enabled && socket.connected
    && userOf(socket) && typeof meeting === "string"
    && socket.data.meetingRoom === `meeting:${meeting}` && socket.rooms.has(`meeting:${meeting}`);

  function snapshot(stream) {
    return {
      stream_id: stream.id, phase: stream.phase, frames: stream.frames,
      buffered: stream.queue.length, in_flight: stream.inFlight, max_buffered: stream.maxBuffered,
      buffer_frames: bufferFrames,
      ack_ms: summarize(stream.ackSamples), lag_ms: summarize(stream.lagSamples),
      final_lag_ms: summarize(stream.finalLagSamples),
      ui_ack_late: stream.uiAckLate, resumes: stream.clock.resumes,
      uptime_s: Math.round((now() - stream.createdAt) / 1000),
    };
  }
  function summaryLine(stream, outcome) {
    const s = snapshot(stream), fmt = (x) => (x ? `${x.p50}/${x.p95}/${x.max}` : "-");
    return `[live-audio] meeting=${stream.meeting} stream=${stream.id} end=${outcome} frames=${s.frames}`
      + ` ack_ms(p50/p95/max)=${fmt(s.ack_ms)} lag_ms=${fmt(s.lag_ms)} final_lag_ms=${fmt(s.final_lag_ms)}`
      + ` max_buffered=${s.max_buffered} ui_ack_late=${s.ui_ack_late} resumes=${s.resumes}`;
  }

  /**
   * Client offsets are relative to that browser's AudioContext. The meeting timeline is shared:
   * timeline = client offset + delta. A clean Start/Stop/Start on the same client clock keeps its
   * delta; a failed stream, another clock or another participant continues from the last
   * acknowledged timeline position plus the wall-clock time that passed since then.
   */
  function claimClock(socket, meeting, request) {
    let clock = clocks.get(meeting);
    if (!clock) {
      if (clocks.size >= 128) throw Error("Meeting timeline capacity occupied");
      clock = { id: request.clock_id, owner: socket.id, ownerUser: userOf(socket), delta: 0,
        end: 0, endWall: now(), next: 0, failed: false, resumes: 0 };
      clocks.set(meeting, clock);
      return clock;
    }
    const sameSource = clock.id === request.clock_id && clock.ownerUser === userOf(socket);
    if (sameSource && request.offset_sample + clock.delta >= clock.end) {
      // Same browser clock: keep exact sample alignment.
    } else {
      const elapsed = Math.max(0, Math.round((now() - clock.endWall) * SAMPLES_PER_MS));
      clock.delta = clock.end + elapsed - request.offset_sample;
    }
    if (clock.failed) clock.resumes++;
    Object.assign(clock, { id: request.clock_id, owner: socket.id, ownerUser: userOf(socket), failed: false });
    return clock;
  }

  function register(socket) {
    socket.emit("audio:config", { enabled: config.enabled, timeout_ms: config.timeoutMs,
      buffer_frames: bufferFrames });
    const replyError = (reply, error) => reply?.({ type: "FAILED", message: error.message });
    socket.on("audio:start", (request, reply) => {
      try {
        if (request?.meeting_id && (
          (socket.data?.meetingRoom === `meeting:${request.meeting_id}` && socket.data.meetingCaptureMode === "MULTITRACK") ||
          socket.rooms?.has(`pilot:${request.meeting_id}`) || socket.data?.pilotMeeting === request.meeting_id
        )) {
          throw Error("Multi-track meetings do not use legacy live audio");
        }
        if (!member(socket, request?.meeting_id)) throw Error("Unauthorized audio meeting or audio disabled");
        const meeting = request.meeting_id;
        if (active.has(meeting)) throw Error("Meeting already has an ASR producer");
        if (!integer(request.offset_sample) || typeof request.clock_id !== "string"
            || request.clock_id.length > 100 || !request.clock_id) throw Error("Invalid audio clock");
        const clock = claimClock(socket, meeting, request);
        const startTimeline = request.offset_sample + clock.delta;
        const stream = { id: randomUUID(), socket, meeting, clock, delta: clock.delta, startTimeline,
          beginTimeline: startTimeline, pending: new Map(), queue: [], inFlight: 0, outbox: new Map(),
          phase: "STARTING", seq: 0, cursor: 0, startReply: reply, last: null,
          frames: 0, maxBuffered: 0, ackSamples: [], lagSamples: [], finalLagSamples: [],
          uiAckLate: 0, createdAt: now() };
        const ws = new WebSocketClass(config.url); stream.ws = ws;
        active.set(meeting, stream);
        // graceful: the Python side is healthy, so end its session with STOP instead of cutting the
        // socket mid-call (a cut can leave Python's single ASR slot retained until it restarts).
        const fail = (message, { graceful = true } = {}) => {
          if (stream.phase === "FAILED" || stream.phase === "STOPPED") return;
          const drainable = graceful && ws.readyState === OPEN && ["READY", "BEGINNING", "RUNNING"].includes(stream.phase);
          const waiting = stream.inFlight;
          stream.phase = "FAILED"; clock.failed = true;
          clearTimeout(stream.timer); clearInterval(stream.statsTimer);
          failures.set(message, (failures.get(message) || 0) + 1);
          stream.startReply?.({ type: "FAILED", message }); stream.startReply = null;
          stream.beginReply?.({ type: "FAILED", message }); stream.beginReply = null;
          stream.stopReply?.({ type: "FAILED", message }); stream.stopReply = null;
          for (const item of stream.pending.values()) {
            clearTimeout(item.timer);
            for (const callback of item.replies) callback?.({ type: "FAILED", message });
          }
          stream.pending.clear(); stream.queue.length = 0; stream.inFlight = 0;
          for (const item of stream.outbox.values()) clearTimeout(item.timer);
          stream.outbox.clear();
          socket.emit("audio:stats", snapshot(stream));
          socket.emit("audio:error", { stream_id: stream.id, message, recoverable: true });
          log(summaryLine(stream, `failed: ${message}`));
          if (drainable) drain(stream, waiting); else ws.close();
          // Audio after the last ACK is lost; a new stream may continue the timeline (claimClock).
          active.delete(meeting);
        };
        stream.fail = fail;
        const internalFail = (message) => fail(message, { graceful: false });
        stream.timer = setTimeout(() => internalFail("ASR startup timeout"), config.timeoutMs);
        ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "START", version: 1,
          secret: config.secret, stream_id: stream.id, meeting_id: meeting,
          sample_rate: 16000, format: "f32le-mono", offset_sample: startTimeline,
          sequence_offset: clock.next })));
        ws.addEventListener("error", () => internalFail("Internal ASR connection failed"));
        ws.addEventListener("close", () => { if (!stream.stopped) internalFail("Internal ASR disconnected"); });
        ws.addEventListener("message", ({ data }) => {
          if (stream.draining) { drainMessage(stream, data); return; }
          try {
            if (typeof data !== "string" || data.length > 262144) throw Error("Invalid internal event");
            const event = JSON.parse(data);
            if (event.stream_id !== stream.id) throw Error("Internal stream mismatch");
            if (event.type === "START_READY" && stream.phase === "STARTING") {
              if (!member(socket, meeting)) throw Error("Meeting membership expired");
              clearTimeout(stream.timer); stream.phase = "READY";
              stream.timer = setTimeout(() => fail("Capture did not begin"), config.timeoutMs);
              stream.startReply?.(event); stream.startReply = null;
            } else if (event.type === "BEGIN_ACK" && stream.phase === "BEGINNING") {
              clearTimeout(stream.timer); stream.phase = "RUNNING";
              stream.statsTimer = setInterval(() => socket.emit("audio:stats", snapshot(stream)), statsIntervalMs);
              stream.statsTimer.unref?.();
              stream.beginReply?.(event); stream.beginReply = null;
            } else if (event.type === "AUDIO_ACK") {
              const item = stream.pending.get(event.sequence);
              if (!item || !item.sent || event.received_samples !== item.end) throw Error("Invalid Python audio ACK");
              clearTimeout(item.timer); stream.pending.delete(event.sequence); stream.inFlight--;
              pushSample(stream.ackSamples, now() - item.sentAt);
              clock.end = stream.beginTimeline + event.received_samples; clock.endWall = now();
              stream.last = { key: item.key, ack: event };
              for (const callback of item.replies) callback?.(event);
              pump(stream);
            } else if (event.type === "transcript_segment") {
              const segment = event.segment;
              if (!validSegment(segment, meeting, stream.id)) throw Error("Invalid public transcript");
              if (stream.outbox.has(event.event_id)) throw Error("Transcript outbox conflict");
              clock.next = Math.max(clock.next, segment.sequence + 1);
              const heardMs = Math.round(clock.end / SAMPLES_PER_MS);
              const lag = Math.max(0, heardMs - (segment.end_ms ?? segment.start_ms));
              if (segment.revision === 1) pushSample(stream.lagSamples, lag);
              if (segment.is_final) pushSample(stream.finalLagSamples, lag);
              if (stream.outbox.size >= 64) {
                // UI is not keeping up: forget the oldest pending UI ACK instead of killing ASR.
                const [oldest, entry] = stream.outbox.entries().next().value;
                clearTimeout(entry.timer); stream.outbox.delete(oldest); stream.uiAckLate++;
              }
              const timer = setTimeout(() => {
                if (!stream.outbox.delete(event.event_id)) return;
                stream.uiAckLate++; finishStop(stream);
              }, config.timeoutMs);
              timer.unref?.();
              stream.outbox.set(event.event_id, { timer });
              // The producer UI ACKs; other room members receive the same event.
              io.to(`protected:meeting:${meeting}`).emit("audio:transcript", event);
              try { onTranscript?.(meeting, event); } catch { /* live analysis must never break ASR relay */ }
              ws.send(JSON.stringify({ type: "TRANSCRIPT_RELAY_ACK", stream_id: stream.id, event_id: event.event_id }));
            } else if (event.type === "STOPPED" && stream.phase === "STOPPING") {
              if (stream.pending.size || event.received_samples !== stream.cursor
                  || !integer(event.next_sequence) || !integer(event.end_sample)) throw Error("Invalid stop accounting");
              clearTimeout(stream.timer);
              clock.end = event.end_sample; clock.endWall = now();
              clock.next = Math.max(clock.next, event.next_sequence);
              stream.stopped = event;
              finishStop(stream);
            } else if (event.type === "FAILED") internalFail(event.message || "Python ASR failure");
            else throw Error("Unexpected internal event");
          } catch (error) { internalFail(error.message); }
        });
      } catch (error) { replyError(reply, error); }
    });
    function owned(request) {
      const stream = active.get(request?.meeting_id);
      if (!member(socket, request?.meeting_id) || stream?.socket !== socket || stream.id !== request.stream_id)
        throw Error("Unauthorized audio stream");
      return stream;
    }
    socket.on("audio:begin", (request, reply) => {
      try {
        const stream = owned(request);
        const timeline = request.offset_sample + stream.delta;
        if (stream.phase !== "READY" || !integer(request.offset_sample)
            || timeline < stream.startTimeline) throw Error("Invalid capture origin/state");
        clearTimeout(stream.timer);
        stream.phase = "BEGINNING"; stream.beginReply = reply; stream.beginTimeline = timeline;
        stream.timer = setTimeout(() => stream.fail("Capture BEGIN timeout"), config.timeoutMs);
        stream.ws.send(JSON.stringify({ type: "BEGIN", stream_id: stream.id, offset_sample: timeline }));
      } catch (error) { replyError(reply, error); }
    });
    socket.on("audio:frame", (request, reply) => {
      let stream;
      try {
        stream = owned(request);
        if (stream.phase !== "RUNNING") throw Error("Audio stream not running");
        const bytes = encodeFrame(request), key = createHash("sha256").update(bytes).digest("hex");
        if (stream.last?.key === key) { reply?.(stream.last.ack); return; }
        const prior = stream.pending.get(request.sequence);
        if (prior) {
          if (prior.key !== key || prior.replies.length >= 4) throw Error("Conflicting/excessive duplicate");
          prior.replies.push(reply); return;
        }
        if (stream.pending.size >= bufferFrames) throw Error("Node audio buffer overflow");
        if (request.sequence !== stream.seq || request.first_sample_index !== stream.cursor) throw Error("Audio gap/order mismatch");
        const end = stream.cursor + request.pcm.length / 4;
        stream.pending.set(request.sequence, { key, end, bytes, replies: [reply], sent: false });
        stream.queue.push(request.sequence);
        stream.seq++; stream.cursor = end; stream.frames++;
        stream.maxBuffered = Math.max(stream.maxBuffered, stream.pending.size);
        pump(stream);
      } catch (error) { replyError(reply, error); stream?.fail(error.message); }
    });
    socket.on("audio:ui-ack", (request) => {
      try {
        const stream = owned(request), entry = stream.outbox.get(request.event_id);
        if (!entry) return;
        clearTimeout(entry.timer); stream.outbox.delete(request.event_id);
        finishStop(stream);
      } catch { /* A different meeting/participant cannot clear the producer outbox. */ }
    });
    socket.on("audio:abort", (request) => {
      try { owned(request).fail("Capture aborted by client"); } catch { /* unauthorized */ }
    });
    socket.on("audio:stop", (request, reply) => {
      try {
        const stream = owned(request);
        if (stream.phase !== "RUNNING" || stream.pending.size) throw Error("Stop requires drained audio ACKs");
        clearInterval(stream.statsTimer);
        stream.phase = "STOPPING"; stream.stopReply = reply;
        stream.timer = setTimeout(() => stream.fail("ASR stop/final delivery timeout"), config.timeoutMs);
        stream.ws.send(JSON.stringify({ type: "STOP", stream_id: stream.id }));
      } catch (error) { replyError(reply, error); }
    });
    const cleanup = () => {
      for (const stream of active.values()) if (stream.socket === socket) stream.fail("Audio owner left/disconnected");
    };
    socket.on("disconnect", cleanup);
    return cleanup;
  }
  /** Forward buffered frames to Python while fewer than PYTHON_IN_FLIGHT are un-ACKed. */
  function pump(stream) {
    while (stream.phase === "RUNNING" && stream.inFlight < PYTHON_IN_FLIGHT && stream.queue.length) {
      const item = stream.pending.get(stream.queue.shift());
      if (!item) continue;
      item.sent = true; item.sentAt = now(); stream.inFlight++;
      item.timer = setTimeout(() => stream.fail("Python AUDIO_ACK timeout; consumption uncertain",
        { graceful: false }), config.timeoutMs);
      const { bytes } = item; item.bytes = null;
      stream.ws.send(bytes);
    }
  }
  /** After a client-side failure: wait for in-flight ACKs, send STOP, relay final text, then close. */
  function drain(stream, waiting) {
    stream.draining = { waiting, stopSent: false };
    stream.drainTimer = setTimeout(() => stream.ws.close(), config.timeoutMs);
    stream.drainTimer.unref?.();
    if (waiting <= 0) sendDrainStop(stream);
  }
  function sendDrainStop(stream) {
    if (stream.draining.stopSent) return;
    stream.draining.stopSent = true;
    stream.ws.send(JSON.stringify({ type: "STOP", stream_id: stream.id }));
  }
  function drainMessage(stream, data) {
    const close = () => { clearTimeout(stream.drainTimer); stream.stopped = true; stream.ws.close(); };
    try {
      const event = JSON.parse(data);
      if (event.stream_id !== stream.id) return close();
      if (event.type === "AUDIO_ACK") {
        if (--stream.draining.waiting <= 0) sendDrainStop(stream);
      } else if (event.type === "transcript_segment") {
        if (!validSegment(event.segment, stream.meeting, stream.id)) return close();
        io.to(`protected:meeting:${stream.meeting}`).emit("audio:transcript", event);
        try { onTranscript?.(stream.meeting, event); } catch { /* never break the relay */ }
        stream.ws.send(JSON.stringify({ type: "TRANSCRIPT_RELAY_ACK", stream_id: stream.id, event_id: event.event_id }));
      } else if (event.type === "STOPPED" || event.type === "FAILED") close();
    } catch { close(); }
  }
  function finishStop(stream) {
    if (!stream.stopped || stream.outbox.size || stream.phase === "STOPPED") return;
    clearTimeout(stream.timer); clearInterval(stream.statsTimer); stream.phase = "STOPPED";
    stream.stopReply?.({ ...stream.stopped, delivery: "ui_processed" });
    stream.socket.emit("audio:stats", snapshot(stream));
    log(summaryLine(stream, "stopped"));
    active.delete(stream.meeting); stream.ws.close();
  }
  return { register, active, clocks, failures, bufferFrames, snapshot };
}
