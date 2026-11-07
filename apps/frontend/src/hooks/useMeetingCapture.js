import { useCallback, useMemo, useRef } from "react";
import { localInputToIsoWithOffset } from "../service/actionsApi";

function pickAudioMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const candidate of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "";
}

function pickVideoMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const candidate of ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "";
}

/**
 * Automatic multi-participant session capture for up to 6 WebRTC peers.
 *
 * - MVP mode: Automatically captures isolated per-speaker audio streams
 *   (1 local mic + up to 5 remote peer streams) plus the combined room video/audio
 *   from mic start to call hang-up, flushing at the end of the meeting for batch ASR + Gemini.
 * - Future extension point (`onAudioChunk`): Invoked every `chunkIntervalMs` with
 *   `{ role, peerKey, speakerId, chunk, offsetMs, timestampMs }` for live streaming ASR + ML router.
 */
export function useMeetingCapture({ onAudioChunk = null, chunkIntervalMs = 1000 } = {}) {
  const activeRef = useRef(false);
  const startMsRef = useRef(0);
  const startIsoRef = useRef(null);
  const audioCtxRef = useRef(null);
  const mixDestRef = useRef(null);

  const masterRecorderRef = useRef(null);
  const localRecorderRef = useRef(null);
  const masterChunksRef = useRef([]);
  const localChunksRef = useRef([]);

  // peerKey -> { recorder, chunks, speakerId, offsetMs, mixed }
  const remoteEntriesRef = useRef(new Map());
  // peerKey -> { stream, speakerId } queued before local stream initializes
  const pendingRemotesRef = useRef(new Map());

  const selfSpeakerRef = useRef("Speaker 1");
  const onChunkRef = useRef(onAudioChunk);
  onChunkRef.current = onAudioChunk;

  const setSelfSpeakerId = useCallback((speakerId) => {
    if (speakerId) selfSpeakerRef.current = speakerId;
  }, []);

  const setPeerSpeakerId = useCallback((peerKey, speakerId) => {
    if (!peerKey || !speakerId) return;
    const entry = remoteEntriesRef.current.get(peerKey);
    if (entry) entry.speakerId = speakerId;
    const pending = pendingRemotesRef.current.get(peerKey);
    if (pending) pending.speakerId = speakerId;
  }, []);

  const attachRemoteStream = useCallback((peerKey, remoteStream, speakerId) => {
    if (!peerKey || !remoteStream || typeof MediaRecorder === "undefined") return;
    if (!activeRef.current) {
      pendingRemotesRef.current.set(peerKey, { stream: remoteStream, speakerId });
      return;
    }

    const remoteAudioTracks = remoteStream.getAudioTracks();
    if (!remoteAudioTracks.length) return;

    let entry = remoteEntriesRef.current.get(peerKey);
    if (!entry) {
      entry = {
        recorder: null,
        chunks: [],
        speakerId: speakerId || `Speaker ${remoteEntriesRef.current.size + 2}`,
        offsetMs: Math.max(0, Date.now() - startMsRef.current),
        mixed: false,
      };
      remoteEntriesRef.current.set(peerKey, entry);
    } else if (speakerId) {
      entry.speakerId = speakerId;
    }

    if (audioCtxRef.current && mixDestRef.current && !entry.mixed) {
      try {
        const audioOnly = new MediaStream(remoteAudioTracks);
        audioCtxRef.current.createMediaStreamSource(audioOnly).connect(mixDestRef.current);
        entry.mixed = true;
      } catch {
        /* AudioContext closed or unavailable */
      }
    }

    if (!entry.recorder) {
      try {
        const remoteOnly = new MediaStream(remoteAudioTracks);
        const audioMime = pickAudioMime();
        const rec = new MediaRecorder(remoteOnly, audioMime ? { mimeType: audioMime } : undefined);
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            entry.chunks.push(ev.data);
            onChunkRef.current?.({
              role: "remote",
              peerKey,
              speakerId: entry.speakerId,
              chunk: ev.data,
              offsetMs: entry.offsetMs,
              timestampMs: Date.now(),
            });
          }
        };
        rec.start(chunkIntervalMs);
        entry.recorder = rec;
      } catch {
        /* Fallback continues with room mix */
      }
    }
  }, [chunkIntervalMs]);

  const detachRemotePeer = useCallback((peerKey) => {
    pendingRemotesRef.current.delete(peerKey);
    const entry = remoteEntriesRef.current.get(peerKey);
    if (entry?.recorder && entry.recorder.state !== "inactive") {
      try { entry.recorder.stop(); } catch { /* ignore */ }
    }
  }, []);

  const startIfNeeded = useCallback((localStream, selfSpeakerId) => {
    if (selfSpeakerId) selfSpeakerRef.current = selfSpeakerId;
    if (activeRef.current || !localStream || typeof MediaRecorder === "undefined") return;
    const localAudioTracks = localStream.getAudioTracks();
    if (!localAudioTracks.length) return;

    try {
      const nowMs = Date.now();
      startMsRef.current = nowMs;
      startIsoRef.current = localInputToIsoWithOffset(new Date(nowMs).toISOString());
      activeRef.current = true;

      masterChunksRef.current = [];
      localChunksRef.current = [];
      remoteEntriesRef.current.clear();

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContextCtor();
      const dest = ctx.createMediaStreamDestination();
      audioCtxRef.current = ctx;
      mixDestRef.current = dest;

      const localAudioOnly = new MediaStream(localAudioTracks);
      ctx.createMediaStreamSource(localAudioOnly).connect(dest);

      const audioMime = pickAudioMime();
      const localRec = new MediaRecorder(localAudioOnly, audioMime ? { mimeType: audioMime } : undefined);
      localRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          localChunksRef.current.push(ev.data);
          onChunkRef.current?.({
            role: "local",
            peerKey: "local",
            speakerId: selfSpeakerRef.current,
            chunk: ev.data,
            offsetMs: 0,
            timestampMs: Date.now(),
          });
        }
      };
      localRec.start(chunkIntervalMs);
      localRecorderRef.current = localRec;

      // Attach any remote streams that arrived before local getUserMedia finished
      for (const [peerKey, pending] of pendingRemotesRef.current.entries()) {
        attachRemoteStream(peerKey, pending.stream, pending.speakerId);
      }
      pendingRemotesRef.current.clear();

      const masterTracks = [...dest.stream.getAudioTracks()];
      const videoTrack = localStream.getVideoTracks()[0];
      if (videoTrack) masterTracks.push(videoTrack);
      const masterStream = new MediaStream(masterTracks);
      const videoMime = pickVideoMime();
      const masterRec = new MediaRecorder(masterStream, videoMime ? { mimeType: videoMime } : undefined);
      masterRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          masterChunksRef.current.push(ev.data);
        }
      };
      masterRec.start(chunkIntervalMs);
      masterRecorderRef.current = masterRec;
    } catch {
      activeRef.current = false;
    }
  }, [attachRemoteStream, chunkIntervalMs]);

  const abort = useCallback(() => {
    activeRef.current = false;
    [masterRecorderRef, localRecorderRef].forEach((ref) => {
      if (ref.current && ref.current.state !== "inactive") {
        try { ref.current.stop(); } catch { /* ignore */ }
      }
      ref.current = null;
    });
    for (const entry of remoteEntriesRef.current.values()) {
      if (entry.recorder && entry.recorder.state !== "inactive") {
        try { entry.recorder.stop(); } catch { /* ignore */ }
      }
    }
    remoteEntriesRef.current.clear();
    pendingRemotesRef.current.clear();
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    mixDestRef.current = null;
  }, []);

  const finalize = useCallback(async () => {
    if (!activeRef.current && masterChunksRef.current.length === 0) {
      return null;
    }
    activeRef.current = false;
    const durationMs = Math.max(0, Date.now() - startMsRef.current);

    const stopRecorder = (rec) =>
      new Promise((resolve) => {
        if (!rec || rec.state === "inactive") {
          resolve();
          return;
        }
        rec.addEventListener("stop", () => resolve(), { once: true });
        try { rec.stop(); } catch { resolve(); }
      });

    const remoteEntries = Array.from(remoteEntriesRef.current.values());
    await Promise.all([
      stopRecorder(masterRecorderRef.current),
      stopRecorder(localRecorderRef.current),
      ...remoteEntries.map((entry) => stopRecorder(entry.recorder)),
    ]);

    masterRecorderRef.current = null;
    localRecorderRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    mixDestRef.current = null;

    const masterBlob = new Blob(masterChunksRef.current, { type: "video/webm" });
    const tracks = [];
    if (localChunksRef.current.length > 0) {
      tracks.push({
        speakerId: selfSpeakerRef.current || "Speaker 1",
        offsetMs: 0,
        blob: new Blob(localChunksRef.current, { type: "audio/webm" }),
      });
    }
    for (const entry of remoteEntries) {
      if (entry.chunks.length > 0) {
        tracks.push({
          speakerId: entry.speakerId || "Participant",
          offsetMs: entry.offsetMs,
          blob: new Blob(entry.chunks, { type: "audio/webm" }),
        });
      }
    }
    remoteEntriesRef.current.clear();
    pendingRemotesRef.current.clear();

    return {
      masterBlob,
      tracks,
      startedAtIso: startIsoRef.current,
      durationMs,
    };
  }, []);

  return useMemo(() => ({
    startIfNeeded,
    attachRemoteStream,
    detachRemotePeer,
    setSelfSpeakerId,
    setPeerSpeakerId,
    finalize,
    abort,
  }), [startIfNeeded, attachRemoteStream, detachRemotePeer, setSelfSpeakerId, setPeerSpeakerId, finalize, abort]);
}
