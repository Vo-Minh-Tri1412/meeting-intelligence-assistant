import { useEffect, useRef, useState } from "react";
import { acceptTranscript, transcriptRows } from "../components/meeting/transcriptState.js";

// Waits before each automatic restart after a mid-meeting failure.
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 8000];
// Errors a restart cannot fix: no microphone, unsupported browser, someone else is producing.
const FATAL = /Microphone|16000|already has an ASR producer|disabled/i;
const FRAME_MS = 100;

export class LiveAudioCapture {
  constructor(socket, meetingId, media, onState, env = globalThis) {
    Object.assign(this, { socket, meetingId, media, onState, env });
    this.phase = "IDLE"; this.pending = new Set(); this.clockId = env.crypto.randomUUID();
    this.clockOrigin = null; this.generation = 0;
    this.timeoutMs = 10000; this.bufferFrames = 4;
    this.autoRestart = false; this.attempt = 0; this.restarts = 0;
  }
  state(phase, error = "") {
    this.phase = phase;
    this.onState({ phase, error, attempt: this.attempt, restarts: this.restarts });
  }
  timer(fn, ms) { return (this.env.setTimeout || setTimeout)(fn, ms); }
  clearTimer(id) { if (id) (this.env.clearTimeout || clearTimeout)(id); }
  request(event, payload, timeoutMs = this.timeoutMs + 1000) {
    return new Promise((resolve, reject) => this.socket.timeout(timeoutMs).emit(event,
      { meeting_id: this.meetingId, stream_id: this.streamId, ...payload }, (error, response) => {
        if (error || response?.type === "FAILED") reject(Error(response?.message || `${event} timeout`));
        else resolve(response);
      }));
  }
  teardown() {
    this.generation++;
    this.node?.port.postMessage({ type: "stop" });
    this.source?.disconnect(); this.node?.disconnect();
    this.node = this.source = null;
    this.pending = new Set();
    this.track?.removeEventListener("ended", this.trackEnded);
    if (this.context && this.context.state !== "closed") Promise.resolve(this.context.close()).catch(() => {});
    // A new AudioContext gets a new clock; the server continues the meeting timeline by wall clock.
    if (this.context) { this.context = null; this.clockId = this.env.crypto.randomUUID(); }
  }
  /** Failures after a stream has run once restart automatically (RETRY_DELAYS_MS), others end in FAILED. */
  fail(message) {
    if (this.phase === "FAILED" || this.phase === "RECONNECTING" || this.disposed) return;
    if (this.streamId) this.socket.emit("audio:abort", { meeting_id: this.meetingId, stream_id: this.streamId });
    this.stopReject?.(Error(message)); this.beginReject?.(Error(message));
    this.clearTimer(this.stableTimer);
    this.teardown();
    if (this.autoRestart && !FATAL.test(message) && this.attempt < RETRY_DELAYS_MS.length) {
      const delay = RETRY_DELAYS_MS[this.attempt++];
      this.state("RECONNECTING", message);
      this.retryTimer = this.timer(() => this.restart(), delay);
    } else {
      this.autoRestart = false;
      this.state("FAILED", message);
    }
  }
  async restart() {
    if (this.disposed || this.phase !== "RECONNECTING") return;
    this.restarts++;
    try { await this.start({ resume: true }); } catch { /* start() already scheduled the next step */ }
  }
  /** Stop automatic restarts (user pressed stop while reconnecting). */
  cancel() {
    this.clearTimer(this.retryTimer); this.autoRestart = false; this.attempt = 0;
    if (this.phase === "RECONNECTING") this.state("STOPPED");
  }
  async start({ resume = false } = {}) {
    const allowed = resume ? ["RECONNECTING"] : ["IDLE", "STOPPED", "FAILED"];
    if (!allowed.includes(this.phase) || this.disposed) throw Error("Capture cannot start in current state");
    if (!resume) { this.attempt = 0; this.restarts = 0; this.autoRestart = false; }
    const generation = ++this.generation;
    this.phase = "STARTING";
    if (!resume) this.state("STARTING");
    try {
      const track = this.media()?.getAudioTracks().find((t) => t.readyState === "live");
      if (!track) throw Error("Microphone permission unavailable or track ended");
      if (!this.context) {
        this.context = new this.env.AudioContext({ sampleRate: 16000 });
        if (this.context.sampleRate !== 16000) throw Error("Browser cannot supply 16000 Hz AudioContext");
        await this.context.resume();
        this.clockOrigin = Math.round(this.context.currentTime * 16000);
        const context = this.context;
        context.onstatechange = () => {
          if (this.context === context && context.state !== "running" && !this.disposed)
            this.fail("Audio clock suspended/lost");
        };
        await this.context.audioWorklet.addModule("/audio/pcm-capture-worklet.js");
      }
      if (this.context.state !== "running") throw Error("Meeting audio clock is not running");
      this.diagnostics = { device_sample_rate: track.getSettings?.().sampleRate ?? null,
        context_sample_rate: this.context.sampleRate, output_format: "f32le-mono", output_sample_rate: 16000 };
      this.env.console?.info("F4 audio format", this.diagnostics);
      const ready = await this.request("audio:start", { clock_id: this.clockId,
        offset_sample: Math.round(this.context.currentTime * 16000) - this.clockOrigin });
      if (generation !== this.generation || this.disposed) throw Error("Capture start canceled");
      if (ready.type !== "START_READY") throw Error("Invalid ASR startup response");
      this.streamId = ready.stream_id; this.sequence = 0;
      this.node = new this.env.AudioWorkletNode(this.context, "pcm-capture");
      this.source = this.context.createMediaStreamSource(new this.env.MediaStream([track]));
      this.track = track;
      this.trackEnded = () => this.fail("Microphone track ended"); track.addEventListener("ended", this.trackEnded);
      // Frames may wait behind the whole server buffer before their ACK.
      const frameTimeout = this.timeoutMs + this.bufferFrames * FRAME_MS + 1000;
      this.node.port.onmessage = ({ data }) => {
        if (generation !== this.generation) return;
        if (data.type === "error") this.fail(data.message);
        else if (data.type === "started") {
          if (data.sample_rate !== 16000 || !Number.isSafeInteger(data.origin_sample)) return this.fail("Invalid worklet clock/rate");
          this.env.console?.info("F4 capture origin", { stream_id: this.streamId,
            worklet_sample_rate: data.sample_rate, origin_sample: data.origin_sample });
          this.begin = this.request("audio:begin", { offset_sample: data.origin_sample - this.clockOrigin });
          this.begin.then(() => {
            if (generation !== this.generation || this.phase !== "STARTING") return;
            this.autoRestart = true;
            this.state("RUNNING");
            // Only a stream that stays up for a while resets the retry budget (no endless flapping).
            this.stableTimer = this.timer(() => { this.attempt = 0; }, 20000);
          }, (e) => this.fail(e.message));
        } else if (data.type === "pcm") {
          if (this.pending.size >= this.bufferFrames) return this.fail("Browser PCM queue overflow");
          const sequence = this.sequence++, pending = this.pending;
          const pcm = new ArrayBuffer(data.pcm.length * 4), view = new DataView(pcm);
          data.pcm.forEach((value, index) => view.setFloat32(index * 4, value, true));
          const operation = (async () => {
            await this.begin;
            const ack = await this.request("audio:frame", { sequence,
              first_sample_index: data.first_sample_index, pcm }, frameTimeout);
            if (ack.type !== "AUDIO_ACK" || ack.sequence !== sequence
                || ack.received_samples !== data.first_sample_index + data.pcm.length) throw Error("Invalid source AUDIO_ACK");
            if (generation === this.generation) this.node?.port.postMessage({ type: "credit" });
          })();
          pending.add(operation);
          operation.catch((e) => { if (generation === this.generation) this.fail(e.message); })
            .finally(() => pending.delete(operation));
        } else if (data.type === "stopped") this.captureStopped?.();
      };
      this.node.port.postMessage({ type: "mute", value: !track.enabled });
      this.node.port.postMessage({ type: "start", credits: this.bufferFrames });
      this.source.connect(this.node); this.node.connect(this.context.destination); // worklet output is silence
    } catch (e) { this.fail(e.message); throw e; }
  }
  setMuted(value) { this.node?.port.postMessage({ type: "mute", value }); }
  async stop() {
    if (this.phase === "RECONNECTING") { this.cancel(); return { type: "STOPPED" }; }
    if (this.phase !== "RUNNING") throw Error("Capture is not running");
    this.autoRestart = false; this.clearTimer(this.stableTimer);
    this.state("STOPPING");
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Worklet stop timeout")), this.timeoutMs);
        this.captureStopped = () => { clearTimeout(timer); resolve(); };
        this.stopReject = (e) => { clearTimeout(timer); reject(e); };
        this.node.port.postMessage({ type: "stop" });
      });
      this.source.disconnect(); this.node.disconnect();
      await Promise.all([...this.pending]);
      const response = await this.request("audio:stop", {});
      if (response.type !== "STOPPED") throw Error("ASR finalization incomplete");
      this.track?.removeEventListener("ended", this.trackEnded);
      this.state("STOPPED");
      return response;
    } catch (e) { this.fail(e.message); throw e; }
  }
  dispose() {
    this.disposed = true; this.generation++;
    this.clearTimer(this.retryTimer); this.clearTimer(this.stableTimer);
    if (this.streamId && !["STOPPED", "IDLE", "FAILED", "RECONNECTING"].includes(this.phase))
      this.socket.emit("audio:abort", { meeting_id: this.meetingId, stream_id: this.streamId });
    this.source?.disconnect(); this.node?.port.postMessage({ type: "stop" }); this.node?.disconnect();
    this.track?.removeEventListener("ended", this.trackEnded);
    if (this.context && this.context.state !== "closed") Promise.resolve(this.context.close()).catch(() => {});
    // Track belongs to WebRTC and is never stopped here.
  }
}

/** Batches row updates so a burst of transcript events renders once per frame. */
function scheduleFlush(ref, flush) {
  if (ref.current) return;
  const run = () => { ref.current = null; flush(); };
  ref.current = typeof requestAnimationFrame === "function"
    ? { cancel: cancelAnimationFrame, id: requestAnimationFrame(run) }
    : { cancel: clearTimeout, id: setTimeout(run, 16) };
}

export function useLiveAudio(socketRef, streamRef, meetingId, enabled = true) {
  const controller = useRef(null), ledger = useRef({}), flushRef = useRef(null);
  const [status, setStatus] = useState({ phase: "IDLE", error: "", attempt: 0, restarts: 0 });
  const [rows, setRows] = useState([]);
  const [stats, setStats] = useState(null);
  useEffect(() => {
    ledger.current = {}; setRows([]); setStats(null);
    setStatus({ phase: "IDLE", error: "", attempt: 0, restarts: 0 });
    const socket = socketRef.current;
    if (!enabled || !socket) return undefined;
    const capture = new LiveAudioCapture(socket, meetingId, () => streamRef.current, setStatus);
    controller.current = capture;
    const transcript = (event) => {
      // ACK first: the server only needs to know the event arrived, not that React rendered it.
      if (capture.streamId && event.stream_id === capture.streamId)
        socket.emit("audio:ui-ack", { meeting_id: meetingId, stream_id: event.stream_id, event_id: event.event_id });
      try {
        ledger.current = acceptTranscript(ledger.current, meetingId, event);
      } catch (e) {
        console.warn("Skipping an invalid transcript event", e.message);
        return;
      }
      scheduleFlush(flushRef, () => setRows(transcriptRows(ledger.current, meetingId)));
    };
    const error = (event) => { if (!event.stream_id || event.stream_id === capture.streamId) capture.fail(event.message); };
    const disconnect = () => capture.fail("Meeting disconnected");
    const config = (event) => {
      if (Number.isFinite(event.timeout_ms) && event.timeout_ms >= 100 && event.timeout_ms <= 120000)
        capture.timeoutMs = event.timeout_ms;
      if (Number.isInteger(event.buffer_frames) && event.buffer_frames >= 1 && event.buffer_frames <= 300)
        capture.bufferFrames = event.buffer_frames;
      if (!event.enabled) setStatus({ phase: "DISABLED", error: "", attempt: 0, restarts: 0 });
    };
    const onStats = (event) => {
      if (event.stream_id === capture.streamId) setStats({ ...event, browser_pending: capture.pending.size });
    };
    socket.on("audio:transcript", transcript); socket.on("audio:error", error); socket.on("disconnect", disconnect);
    socket.on("audio:config", config); socket.on("audio:stats", onStats);
    return () => {
      socket.off("audio:transcript", transcript); socket.off("audio:error", error); socket.off("disconnect", disconnect);
      socket.off("audio:config", config); socket.off("audio:stats", onStats);
      flushRef.current?.cancel(flushRef.current.id); flushRef.current = null;
      capture.dispose(); controller.current = null;
    };
  }, [meetingId, socketRef, streamRef, enabled]);
  return { ...status, rows, stats, start: () => controller.current?.start().catch(() => {}),
    stop: () => controller.current?.stop().catch(() => {}), mute: (value) => controller.current?.setMuted(value) };
}
