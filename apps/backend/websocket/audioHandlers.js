import { randomUUID, createHash } from "node:crypto";

const integer = (x) => Number.isSafeInteger(x) && x >= 0;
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

export function createAudioRelay(io, config, { WebSocketClass = globalThis.WebSocket, onTranscript = null } = {}) {
  const active = new Map(), clocks = new Map();
  if (config.enabled) {
    const url = new URL(config.url);
    if (!WebSocketClass || config.secret.length < 32 || !Number.isFinite(config.timeoutMs)
        || config.timeoutMs < 100 || config.timeoutMs > 120000
        || !["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.search
        || (url.protocol === "ws:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) {
      throw Error("Invalid internal live audio configuration; use loopback or trusted TLS");
    }
  }
  const member = (socket, meeting) => config.enabled && socket.connected
    && socket.request.session?.user?.emailId && typeof meeting === "string"
    && socket.data.meetingRoom === `meeting:${meeting}` && socket.rooms.has(`meeting:${meeting}`);

  function register(socket) {
    socket.emit("audio:config", { enabled: config.enabled, timeout_ms: config.timeoutMs });
    const replyError = (reply, error) => reply?.({ type: "FAILED", message: error.message });
    socket.on("audio:start", (request, reply) => {
      try {
        if (!member(socket, request?.meeting_id)) throw Error("Unauthorized audio meeting or audio disabled");
        const meeting = request.meeting_id;
        if (active.has(meeting)) throw Error("Meeting already has an ASR producer");
        if (!integer(request.offset_sample) || typeof request.clock_id !== "string"
            || request.clock_id.length > 100 || !request.clock_id) throw Error("Invalid audio clock");
        let clock = clocks.get(meeting);
        if (clock && (clock.id !== request.clock_id || clock.owner !== socket.id || clock.failed
            || request.offset_sample < clock.end)) throw Error("Meeting audio clock lost or moved backward");
        if (!clock) {
          if (clocks.size >= 128) throw Error("Meeting timeline capacity occupied");
          clock = { id: request.clock_id, owner: socket.id, end: 0, next: 0 };
          clocks.set(meeting, clock);
        }
        const stream = { id: randomUUID(), socket, meeting, clock, pending: new Map(), outbox: new Map(),
          phase: "STARTING", seq: 0, cursor: 0, startReply: reply, last: null };
        const ws = new WebSocketClass(config.url); stream.ws = ws;
        active.set(meeting, stream);
        const fail = (message) => {
          if (stream.phase === "FAILED" || stream.phase === "STOPPED") return;
          stream.phase = "FAILED"; clock.failed = true;
          clearTimeout(stream.timer);
          stream.startReply?.({ type: "FAILED", message }); stream.startReply = null;
          stream.beginReply?.({ type: "FAILED", message }); stream.beginReply = null;
          stream.stopReply?.({ type: "FAILED", message }); stream.stopReply = null;
          for (const item of stream.pending.values()) {
            clearTimeout(item.timer);
            for (const callback of item.replies) callback?.({ type: "FAILED", message });
          }
          stream.pending.clear();
          for (const item of stream.outbox.values()) clearTimeout(item.timer);
          socket.emit("audio:error", { stream_id: stream.id, message });
          ws.close();
          // Clock is poisoned: no replay/restart after uncertain feed consumption.
          active.delete(meeting);
        };
        stream.fail = fail;
        stream.timer = setTimeout(() => fail("ASR startup timeout"), config.timeoutMs);
        ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "START", version: 1,
          secret: config.secret, stream_id: stream.id, meeting_id: meeting,
          sample_rate: 16000, format: "f32le-mono", offset_sample: request.offset_sample,
          sequence_offset: clock.next })));
        ws.addEventListener("error", () => fail("Internal ASR connection failed"));
        ws.addEventListener("close", () => { if (!stream.stopped) fail("Internal ASR disconnected"); });
        ws.addEventListener("message", ({ data }) => {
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
              stream.beginReply?.(event); stream.beginReply = null;
            } else if (event.type === "AUDIO_ACK") {
              const item = stream.pending.get(event.sequence);
              if (!item || event.received_samples !== item.end) throw Error("Invalid Python audio ACK");
              clearTimeout(item.timer); stream.pending.delete(event.sequence);
              stream.last = { key: item.key, ack: event };
              for (const callback of item.replies) callback?.(event);
            } else if (event.type === "transcript_segment") {
              const segment = event.segment;
              if (!segment || segment.meeting_id !== meeting || !segment.segment_id?.startsWith(`${stream.id}-`)
                  || !integer(segment.sequence) || !integer(segment.start_ms)
                  || !Number.isInteger(segment.revision) || segment.revision < 1
                  || typeof segment.text !== "string" || !segment.text.trim()
                  || segment.schema_version !== "0.1.0" || typeof segment.is_final !== "boolean"
                  || (segment.end_ms !== null && (!integer(segment.end_ms) || segment.end_ms < segment.start_ms))
                  || segment.speaker_id !== null) throw Error("Invalid public transcript");
              if (stream.outbox.size >= 64 || stream.outbox.has(event.event_id)) throw Error("Transcript outbox overflow/conflict");
              const timer = setTimeout(() => fail("Transcript UI ACK timeout"), config.timeoutMs);
              stream.outbox.set(event.event_id, { timer });
              // One required authorized UI consumer (producer); other room members receive the same event.
              io.to(`meeting:${meeting}`).emit("audio:transcript", event);
              try { onTranscript?.(meeting, event); } catch { /* live analysis must never break ASR relay */ }
              ws.send(JSON.stringify({ type: "TRANSCRIPT_RELAY_ACK", stream_id: stream.id, event_id: event.event_id }));
            } else if (event.type === "STOPPED" && stream.phase === "STOPPING") {
              if (stream.pending.size || event.received_samples !== stream.cursor
                  || !integer(event.next_sequence) || !integer(event.end_sample)) throw Error("Invalid stop accounting");
              clearTimeout(stream.timer);
              clock.end = event.end_sample; clock.next = event.next_sequence;
              stream.stopped = event;
              finishStop(stream);
            } else if (event.type === "FAILED") fail(event.message || "Python ASR failure");
            else throw Error("Unexpected internal event");
          } catch (error) { fail(error.message); }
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
        if (stream.phase !== "READY" || !integer(request.offset_sample)
            || request.offset_sample < stream.clock.end) throw Error("Invalid capture origin/state");
        clearTimeout(stream.timer);
        stream.phase = "BEGINNING"; stream.beginReply = reply;
        stream.timer = setTimeout(() => stream.fail("Capture BEGIN timeout"), config.timeoutMs);
        stream.ws.send(JSON.stringify({ type: "BEGIN", stream_id: stream.id, offset_sample: request.offset_sample }));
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
        if (stream.pending.size >= 4) throw Error("Node audio queue overflow");
        if (request.sequence !== stream.seq || request.first_sample_index !== stream.cursor) throw Error("Audio gap/order mismatch");
        const end = stream.cursor + request.pcm.length / 4;
        const timer = setTimeout(() => stream.fail("Python AUDIO_ACK timeout; consumption uncertain"), config.timeoutMs);
        stream.pending.set(request.sequence, { key, end, replies: [reply], timer });
        stream.seq++; stream.cursor = end; stream.ws.send(bytes);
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
      try { owned(request).fail("Capture aborted; timeline continuity unavailable"); } catch { /* unauthorized */ }
    });
    socket.on("audio:stop", (request, reply) => {
      try {
        const stream = owned(request);
        if (stream.phase !== "RUNNING" || stream.pending.size) throw Error("Stop requires drained audio ACKs");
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
  function finishStop(stream) {
    if (!stream.stopped || stream.outbox.size) return;
    clearTimeout(stream.timer); stream.phase = "STOPPED";
    stream.stopReply?.({ ...stream.stopped, delivery: "ui_processed" });
    active.delete(stream.meeting); stream.ws.close();
  }
  return { register, active, clocks };
}
