import { useEffect, useState } from "react";

const RMS_THRESHOLD = 0.035;
const SAMPLE_INTERVAL_MS = 150;
const HANGOVER_MS = 500;

/**
 * Resilient active-speaker detector for a MediaStream's audio track.
 * Re-binds automatically if tracks are added/removed, handles suspended AudioContexts,
 * and applies short hangover smoothing to prevent flicker between syllables.
 */
export function useSpeaking(stream, enabled = true) {
  const [speaking, setSpeaking] = useState(false);
  const [trackVersion, setTrackVersion] = useState(0);

  useEffect(() => {
    if (!stream || typeof stream.addEventListener !== "function") return undefined;
    const bump = () => setTrackVersion((v) => v + 1);
    stream.addEventListener("addtrack", bump);
    stream.addEventListener("removetrack", bump);
    return () => {
      stream.removeEventListener("addtrack", bump);
      stream.removeEventListener("removetrack", bump);
    };
  }, [stream]);

  useEffect(() => {
    const AudioCtx = typeof AudioContext !== "undefined"
      ? AudioContext
      : (typeof window !== "undefined" ? window.webkitAudioContext : undefined);
    const track = stream?.getAudioTracks?.()[0];
    if (!enabled || !track || track.readyState === "ended" || !AudioCtx) {
      setSpeaking(false);
      return undefined;
    }

    let ctx;
    let source;
    let analyser;
    let disposed = false;
    let lastLoudAt = 0;

    try {
      ctx = new AudioCtx();
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(analyser);
    } catch {
      setSpeaking(false);
      if (ctx) void ctx.close().catch(() => {});
      return undefined;
    }

    const data = new Uint8Array(analyser.fftSize);
    const onEnded = () => {
      if (!disposed) setSpeaking(false);
    };
    track.addEventListener?.("ended", onEnded);

    const timer = window.setInterval(() => {
      if (disposed) return;
      if (track.readyState !== "live" || !track.enabled || track.muted) {
        setSpeaking(false);
        return;
      }
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const norm = (data[i] - 128) / 128;
        sum += norm * norm;
      }
      const rms = Math.sqrt(sum / data.length);
      const now = Date.now();
      if (rms > RMS_THRESHOLD) {
        lastLoudAt = now;
        setSpeaking(true);
      } else if (now - lastLoudAt > HANGOVER_MS) {
        setSpeaking(false);
      }
    }, SAMPLE_INTERVAL_MS);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      track.removeEventListener?.("ended", onEnded);
      try { source?.disconnect(); } catch { /* ignore */ }
      void ctx.close().catch(() => {});
    };
  }, [stream, enabled, trackVersion]);

  return speaking;
}
