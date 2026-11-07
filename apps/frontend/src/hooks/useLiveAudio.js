import { useEffect, useRef, useState } from "react";
import { acceptTranscript, transcriptRows } from "../components/meeting/transcriptState.js";

export class LiveAudioCapture {
  constructor(socket, meetingId, media, onState, env = globalThis) {
    Object.assign(this, { socket, meetingId, media, onState, env });
    this.phase = "IDLE"; this.pending = new Set(); this.clockId = env.crypto.randomUUID();
    this.clockOrigin = null; this.lost = false; this.generation = 0;
    this.timeoutMs = 10000;
  }
  state(phase, error = "") { this.phase = phase; this.onState({ phase, error }); }
  request(event, payload) {
    return new Promise((resolve, reject) => this.socket.timeout(this.timeoutMs + 1000).emit(event,
      { meeting_id: this.meetingId, stream_id: this.streamId, ...payload }, (error, response) => {
        if (error || response?.type === "FAILED") reject(Error(response?.message || `${event} timeout`));
        else resolve(response);
      }));
  }
  fail(message) {
    if (this.phase === "FAILED") return;
    this.lost = true; this.generation++;
    if (this.streamId) this.socket.emit("audio:abort", { meeting_id: this.meetingId, stream_id: this.streamId });
    this.node?.port.postMessage({ type: "stop" });
    this.source?.disconnect(); this.node?.disconnect();
    this.stopReject?.(Error(message)); this.beginReject?.(Error(message));
    this.state("FAILED", message);
    if (this.context && this.context.state !== "closed") Promise.resolve(this.context.close()).catch(() => {});
  }
  async start() {
    if (!["IDLE", "STOPPED"].includes(this.phase) || this.lost) throw Error("Capture cannot start in current state");
    const generation = ++this.generation;
    this.state("STARTING");
    try {
      const track = this.media()?.getAudioTracks().find((t) => t.readyState === "live");
      if (!track) throw Error("Microphone permission unavailable or track ended");
      if (!this.context) {
        this.context = new this.env.AudioContext({ sampleRate: 16000 });
        if (this.context.sampleRate !== 16000) throw Error("Browser cannot supply 16000 Hz AudioContext");
        await this.context.resume();
        this.clockOrigin = Math.round(this.context.currentTime * 16000);
        this.context.onstatechange = () => {
          if (this.context.state !== "running" && !this.disposed) this.fail("Audio clock suspended/lost; seamless continuation unavailable");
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
      this.node.port.onmessage = ({ data }) => {
        if (generation !== this.generation) return;
        if (data.type === "error") this.fail(data.message);
        else if (data.type === "started") {
          if (data.sample_rate !== 16000 || !Number.isSafeInteger(data.origin_sample)) return this.fail("Invalid worklet clock/rate");
          this.env.console?.info("F4 capture origin", { stream_id: this.streamId,
            worklet_sample_rate: data.sample_rate, origin_sample: data.origin_sample });
          this.begin = this.request("audio:begin", { offset_sample: data.origin_sample - this.clockOrigin });
          this.begin.then(() => { if (this.phase === "STARTING") this.state("RUNNING"); }, (e) => this.fail(e.message));
        } else if (data.type === "pcm") {
          if (this.pending.size >= 4) return this.fail("Browser PCM queue overflow");
          const sequence = this.sequence++;
          const pcm = new ArrayBuffer(data.pcm.length * 4), view = new DataView(pcm);
          data.pcm.forEach((value, index) => view.setFloat32(index * 4, value, true));
          const operation = (async () => {
            await this.begin;
            const ack = await this.request("audio:frame", { sequence,
              first_sample_index: data.first_sample_index, pcm });
            if (ack.type !== "AUDIO_ACK" || ack.sequence !== sequence
                || ack.received_samples !== data.first_sample_index + data.pcm.length) throw Error("Invalid source AUDIO_ACK");
            this.node?.port.postMessage({ type: "credit" });
          })();
          this.pending.add(operation);
          operation.catch((e) => this.fail(e.message)).finally(() => this.pending.delete(operation));
        } else if (data.type === "stopped") this.captureStopped?.();
      };
      this.node.port.postMessage({ type: "mute", value: !track.enabled });
      this.node.port.postMessage({ type: "start" });
      this.source.connect(this.node); this.node.connect(this.context.destination); // worklet output is silence
    } catch (e) { this.fail(e.message); throw e; }
  }
  setMuted(value) { this.node?.port.postMessage({ type: "mute", value }); }
  async stop() {
    if (this.phase !== "RUNNING") throw Error("Capture is not running");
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
    if (this.streamId && !["STOPPED", "IDLE"].includes(this.phase))
      this.socket.emit("audio:abort", { meeting_id: this.meetingId, stream_id: this.streamId });
    this.source?.disconnect(); this.node?.port.postMessage({ type: "stop" }); this.node?.disconnect();
    this.track?.removeEventListener("ended", this.trackEnded);
    if (this.context && this.context.state !== "closed") Promise.resolve(this.context.close()).catch(() => {});
    // Track belongs to WebRTC and is never stopped here.
  }
}

export function useLiveAudio(socketRef, streamRef, meetingId, enabled = true) {
  const controller = useRef(null), ledger = useRef({});
  const [status, setStatus] = useState({ phase: "IDLE", error: "" });
  const [rows, setRows] = useState([]);
  useEffect(() => {
    ledger.current = {}; setRows([]); setStatus({ phase: "IDLE", error: "" });
    const socket = socketRef.current;
    if (!enabled || !socket) return undefined;
    const capture = new LiveAudioCapture(socket, meetingId, () => streamRef.current, setStatus);
    controller.current = capture;
    const transcript = (event) => {
      try {
        ledger.current = acceptTranscript(ledger.current, meetingId, event);
        setRows(transcriptRows(ledger.current, meetingId));
        socket.emit("audio:ui-ack", { meeting_id: meetingId, stream_id: event.stream_id, event_id: event.event_id });
      } catch (e) { capture.fail(e.message); }
    };
    const error = (event) => capture.fail(event.message);
    const disconnect = () => capture.fail("Meeting disconnected; audio timeline continuation unavailable");
    const config = (event) => {
      if (Number.isFinite(event.timeout_ms) && event.timeout_ms >= 100 && event.timeout_ms <= 120000)
        capture.timeoutMs = event.timeout_ms;
      if (!event.enabled) setStatus({ phase: "DISABLED", error: "Live ASR is disabled on the server." });
    };
    socket.on("audio:transcript", transcript); socket.on("audio:error", error); socket.on("disconnect", disconnect);
    socket.on("audio:config", config);
    return () => {
      socket.off("audio:transcript", transcript); socket.off("audio:error", error); socket.off("disconnect", disconnect);
      socket.off("audio:config", config);
      capture.dispose(); controller.current = null;
    };
  }, [meetingId, socketRef, streamRef, enabled]);
  return { ...status, rows, start: () => controller.current?.start().catch(() => {}),
    stop: () => controller.current?.stop().catch(() => {}), mute: (value) => controller.current?.setMuted(value) };
}
