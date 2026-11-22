/* Bounded capture only. The Web Audio graph supplies actual 16 kHz resampling. */
class PCMCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false; this.credits = 0; this.used = 0; this.cursor = 0;
    this.frame = new Float32Array(1600); this.muted = false;
    this.port.onmessage = ({ data }) => {
      if (data.type === "start") {
        if (sampleRate !== 16000 || this.active) { this.error("Invalid capture start/rate"); return; }
        // Credits = frames that may wait for an ACK; the server advertises its buffer size.
        this.maxCredits = Number.isInteger(data.credits) ? Math.min(300, Math.max(1, data.credits)) : 4;
        this.active = true; this.started = false; this.credits = this.maxCredits; this.cursor = this.used = 0;
      } else if (data.type === "credit") this.credits = Math.min(this.maxCredits, this.credits + 1);
      else if (data.type === "mute") this.muted = Boolean(data.value);
      else if (data.type === "stop") {
        this.active = false;
        if (this.used) this.emitFrame();
        this.port.postMessage({ type: "stopped", samples: this.cursor });
      }
    };
  }
  error(message) { this.active = false; this.used = 0; this.port.postMessage({ type: "error", message }); }
  emitFrame() {
    if (!this.credits) { this.error("Capture overrun: no PCM credit"); return; }
    const pcm = this.frame.slice(0, this.used);
    this.port.postMessage({ type: "pcm", first_sample_index: this.cursor, pcm }, [pcm.buffer]);
    this.cursor += this.used; this.used = 0; this.credits--;
  }
  process(inputs) {
    if (!this.active) return true;
    const channels = inputs[0];
    if (!channels?.length || !channels[0].length) return true;
    if (!this.started) {
      this.started = true;
      this.port.postMessage({ type: "started", origin_sample: currentFrame, sample_rate: sampleRate });
    }
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      if (!this.muted) for (const channel of channels) value += channel[i] / channels.length;
      if (!Number.isFinite(value)) { this.error("Invalid microphone PCM"); return true; }
      // A browser's audio processing can overshoot full scale before transport.
      this.frame[this.used++] = Math.max(-1, Math.min(1, value));
      if (this.used === 1600) {
        this.emitFrame();
        if (!this.active) break;
      }
    }
    return true;
  }
}
registerProcessor("pcm-capture", PCMCaptureProcessor);
