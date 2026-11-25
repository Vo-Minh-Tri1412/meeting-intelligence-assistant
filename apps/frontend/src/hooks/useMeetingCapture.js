import { useCallback, useEffect, useRef, useState } from "react";
import { localInputToIsoWithOffset } from "../service/actionsApi";

function pickRecorderMime(candidates) {
  if (typeof MediaRecorder === "undefined") return "";
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

const AUDIO_MIMES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
];
const VIDEO_MIMES = [
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9,opus",
  "video/webm",
];

function stopRecorderAndWait(recorder) {
  if (!recorder || recorder.state === "inactive") return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    recorder.addEventListener("stop", done, { once: true });
    window.setTimeout(done, 1500);
    try {
      recorder.stop();
    } catch {
      done();
    }
  });
}

/**
 * Multi-track WebRTC meeting recorder.
 *
 * Key resilience guarantees:
 * 1. Room mix timeline starts immediately via `startSession()` (using a silent WebAudio keepalive
 *    oscillator), so remote participants are recorded from t=0 even if the local user keeps their
 *    microphone turned OFF.
 * 2. Every local mic activation or remote peer join / rejoin / WebRTC renegotiation opens a
 *    standalone WebM recording segment with its own valid EBML header and exact `offsetMs`
 *    relative to `startMs`, so leaving and rejoining a room never corrupts or drops audio.
 */
export function useMeetingCapture({ onChunk, chunkIntervalMs = 2000 } = {}) {
  const activeRef = useRef(false);
  const startMsRef = useRef(0);
  const displayStartMsRef = useRef(0);
  const startIsoRef = useRef(null);
  const selfSpeakerRef = useRef("");
  const seqRef = useRef(0);

  const audioCtxRef = useRef(null);
  const mixDestRef = useRef(null);
  const keepaliveOscRef = useRef(null);
  const masterRecorderRef = useRef(null);
  const masterChunksRef = useRef([]);
  const masterMimeRef = useRef("audio/webm");

  // Local mic tracking (supports turning mic on mid-call or re-acquiring mic)
  const activeLocalRef = useRef(null); // { trackIds, segment }
  const localSegmentsRef = useRef([]);

  // Remote peer tracking (supports disconnect + rejoin or SDP renegotiation)
  const activeRemoteByPeerRef = useRef(new Map()); // peerKey -> { trackIds, segment }
  const remoteSegmentsRef = useRef([]);
  const pendingRemotesRef = useRef(new Map()); // peerKey -> { stream, speakerId }

  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const onChunkRef = useRef(onChunk);
  onChunkRef.current = onChunk;

  const syncClock = useCallback((startedAtMs, serverNowMs) => {
    if (!Number.isFinite(startedAtMs)) return;
    const now = Date.now();
    const clockOffsetMs = Number.isFinite(serverNowMs) ? serverNowMs - now : 0;
    const syncedStart = startedAtMs - clockOffsetMs;
    displayStartMsRef.current = syncedStart;
    if (activeRef.current) {
      setElapsedSec(Math.max(0, Math.floor((now - syncedStart) / 1000)));
    }
  }, []);

  useEffect(() => {
    if (!isRecording) {
      setElapsedSec(0);
      return undefined;
    }
    const updateElapsed = () => {
      const baseMs = displayStartMsRef.current || startMsRef.current;
      if (activeRef.current && baseMs > 0) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - baseMs) / 1000)));
      }
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  const startTrackSegment = useCallback((role, key, audioTracks, speakerId) => {
    if (!activeRef.current || !audioTracks.length || typeof MediaRecorder === "undefined") {
      return null;
    }
    seqRef.current += 1;
    const segmentId = `${key}#${seqRef.current}`;
    const offsetMs = Math.max(0, Date.now() - startMsRef.current);

    if (audioCtxRef.current && mixDestRef.current) {
      try {
        if (audioCtxRef.current.state === "suspended") {
          audioCtxRef.current.resume().catch(() => {});
        }
        const mixStream = new MediaStream(audioTracks);
        audioCtxRef.current.createMediaStreamSource(mixStream).connect(mixDestRef.current);
      } catch {
        /* AudioContext unavailable */
      }
    }

    const segment = {
      segmentId,
      peerKey: key,
      speakerId: speakerId || "",
      offsetMs,
      chunks: [],
      mimeType: "audio/webm",
      recorder: null,
    };

    try {
      const onlyAudio = new MediaStream(audioTracks);
      const audioMime = pickRecorderMime(AUDIO_MIMES);
      const rec = new MediaRecorder(onlyAudio, audioMime ? { mimeType: audioMime } : undefined);
      segment.mimeType = rec.mimeType || audioMime || "audio/webm";
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          segment.chunks.push(ev.data);
          onChunkRef.current?.({
            role,
            peerKey: key,
            speakerId: segment.speakerId,
            chunk: ev.data,
            offsetMs: segment.offsetMs,
            timestampMs: Date.now(),
          });
        }
      };
      rec.start(chunkIntervalMs);
      segment.recorder = rec;
    } catch {
      /* Master mix continues even if individual recorder fails */
    }
    return segment;
  }, [chunkIntervalMs]);

  const attachLocalStream = useCallback((localStream, selfSpeakerId) => {
    if (selfSpeakerId) {
      selfSpeakerRef.current = selfSpeakerId;
      if (activeLocalRef.current?.segment) {
        activeLocalRef.current.segment.speakerId = selfSpeakerId;
      }
    }
    if (!localStream || !activeRef.current) return;
    const audioTracks = localStream.getAudioTracks().filter((t) => t.readyState !== "ended");
    if (!audioTracks.length) return;
    const trackIds = audioTracks.map((t) => t.id).sort().join(",");
    const current = activeLocalRef.current;
    if (
      current &&
      current.trackIds === trackIds &&
      current.segment?.recorder &&
      current.segment.recorder.state !== "inactive"
    ) {
      return;
    }
    if (current?.segment?.recorder && current.segment.recorder.state !== "inactive") {
      try { current.segment.recorder.stop(); } catch { /* ignore */ }
    }
    const segment = startTrackSegment(
      "local",
      "self",
      audioTracks,
      selfSpeakerId || selfSpeakerRef.current || "Host",
    );
    if (segment) {
      localSegmentsRef.current.push(segment);
      activeLocalRef.current = { trackIds, segment };
    }
  }, [startTrackSegment]);

  const attachRemoteStream = useCallback((peerKey, remoteStream, speakerId) => {
    if (!peerKey || !remoteStream) return;
    const remoteAudioTracks = remoteStream.getAudioTracks().filter((t) => t.readyState !== "ended");
    if (!remoteAudioTracks.length) return;

    if (!activeRef.current) {
      pendingRemotesRef.current.set(peerKey, { stream: remoteStream, speakerId });
      return;
    }

    const trackIds = remoteAudioTracks.map((t) => t.id).sort().join(",");
    const current = activeRemoteByPeerRef.current.get(peerKey);
    if (
      current &&
      current.trackIds === trackIds &&
      current.segment?.recorder &&
      current.segment.recorder.state !== "inactive"
    ) {
      if (speakerId) current.segment.speakerId = speakerId;
      return;
    }

    if (current?.segment?.recorder && current.segment.recorder.state !== "inactive") {
      try { current.segment.recorder.stop(); } catch { /* ignore */ }
    }

    const segment = startTrackSegment(
      "remote",
      peerKey,
      remoteAudioTracks,
      speakerId || current?.segment?.speakerId || "",
    );
    if (segment) {
      remoteSegmentsRef.current.push(segment);
      activeRemoteByPeerRef.current.set(peerKey, { trackIds, segment });
    }
  }, [startTrackSegment]);

  const updatePeerSpeaker = useCallback((peerKey, speakerId) => {
    if (!peerKey || !speakerId) return;
    const active = activeRemoteByPeerRef.current.get(peerKey);
    if (active?.segment) active.segment.speakerId = speakerId;
    const pending = pendingRemotesRef.current.get(peerKey);
    if (pending) pending.speakerId = speakerId;
  }, []);

  const detachRemotePeer = useCallback((peerKey) => {
    pendingRemotesRef.current.delete(peerKey);
    const active = activeRemoteByPeerRef.current.get(peerKey);
    if (active?.segment?.recorder && active.segment.recorder.state !== "inactive") {
      try { active.segment.recorder.stop(); } catch { /* ignore */ }
    }
    activeRemoteByPeerRef.current.delete(peerKey);
  }, []);

  const detachAllRemotePeers = useCallback(() => {
    pendingRemotesRef.current.clear();
    for (const active of activeRemoteByPeerRef.current.values()) {
      if (active?.segment?.recorder && active.segment.recorder.state !== "inactive") {
        try { active.segment.recorder.stop(); } catch { /* ignore */ }
      }
    }
    activeRemoteByPeerRef.current.clear();
  }, []);

  const startSession = useCallback((selfSpeakerId, optionalLocalStream = null) => {
    if (selfSpeakerId) selfSpeakerRef.current = selfSpeakerId;
    if (activeRef.current) {
      if (optionalLocalStream) attachLocalStream(optionalLocalStream, selfSpeakerId);
      return;
    }
    if (typeof MediaRecorder === "undefined") return;

    try {
      const nowMs = Date.now();
      startMsRef.current = nowMs;
      if (!displayStartMsRef.current) displayStartMsRef.current = nowMs;
      startIsoRef.current = localInputToIsoWithOffset(new Date(nowMs).toISOString());
      activeRef.current = true;
      setIsRecording(true);

      masterChunksRef.current = [];
      localSegmentsRef.current = [];
      remoteSegmentsRef.current = [];
      activeLocalRef.current = null;
      activeRemoteByPeerRef.current.clear();

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContextCtor();
      const dest = ctx.createMediaStreamDestination();

      // Silent keepalive oscillator guarantees continuous WebM clock from t=0 even when all mics are muted
      const osc = ctx.createOscillator();
      const silenceGain = ctx.createGain();
      silenceGain.gain.value = 0;
      osc.connect(silenceGain);
      silenceGain.connect(dest);
      osc.start();

      audioCtxRef.current = ctx;
      mixDestRef.current = dest;
      keepaliveOscRef.current = osc;

      const localVideoTracks = optionalLocalStream
        ? optionalLocalStream.getVideoTracks().filter((t) => t.readyState !== "ended")
        : [];
      const masterTracks = [...dest.stream.getAudioTracks(), ...localVideoTracks];
      const masterStream = new MediaStream(masterTracks);
      const preferredMasterMime = localVideoTracks.length
        ? pickRecorderMime(VIDEO_MIMES)
        : pickRecorderMime(AUDIO_MIMES);
      const masterRec = new MediaRecorder(
        masterStream,
        preferredMasterMime ? { mimeType: preferredMasterMime } : undefined,
      );
      masterMimeRef.current =
        masterRec.mimeType || preferredMasterMime || (localVideoTracks.length ? "video/webm" : "audio/webm");
      masterRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          masterChunksRef.current.push(ev.data);
          onChunkRef.current?.({
            role: "master",
            chunk: ev.data,
            offsetMs: 0,
            timestampMs: Date.now(),
          });
        }
      };
      masterRec.start(chunkIntervalMs);
      masterRecorderRef.current = masterRec;

      if (optionalLocalStream) {
        attachLocalStream(optionalLocalStream, selfSpeakerId);
      }

      for (const [peerKey, pending] of pendingRemotesRef.current.entries()) {
        attachRemoteStream(peerKey, pending.stream, pending.speakerId);
      }
      pendingRemotesRef.current.clear();
    } catch {
      activeRef.current = false;
      setIsRecording(false);
    }
  }, [attachLocalStream, attachRemoteStream, chunkIntervalMs]);

  // Backward-compatible alias
  const startIfNeeded = useCallback((localStream, selfSpeakerId) => {
    startSession(selfSpeakerId, localStream);
  }, [startSession]);

  const setSelfSpeaker = useCallback((speakerId) => {
    if (!speakerId) return;
    selfSpeakerRef.current = speakerId;
    for (const seg of localSegmentsRef.current) {
      seg.speakerId = speakerId;
    }
  }, []);

  const finalize = useCallback(async () => {
    if (!activeRef.current) return null;
    activeRef.current = false;
    setIsRecording(false);
    const durationMs = Math.max(0, Date.now() - startMsRef.current);

    const stopPromises = [stopRecorderAndWait(masterRecorderRef.current)];
    for (const seg of localSegmentsRef.current) {
      if (seg.recorder) stopPromises.push(stopRecorderAndWait(seg.recorder));
    }
    for (const seg of remoteSegmentsRef.current) {
      if (seg.recorder) stopPromises.push(stopRecorderAndWait(seg.recorder));
    }
    await Promise.all(stopPromises);

    try { keepaliveOscRef.current?.stop(); } catch { /* ignore */ }
    keepaliveOscRef.current = null;
    if (audioCtxRef.current) {
      try { await audioCtxRef.current.close(); } catch { /* ignore */ }
      audioCtxRef.current = null;
      mixDestRef.current = null;
    }

    const masterMime = masterMimeRef.current || "audio/webm";
    const masterBlob = new Blob(masterChunksRef.current, { type: masterMime });

    const tracks = [];
    for (const seg of localSegmentsRef.current) {
      if (seg.chunks.length > 0) {
        const blob = new Blob(seg.chunks, { type: seg.mimeType || "audio/webm" });
        if (blob.size > 0) {
          tracks.push({
            speakerId: seg.speakerId || selfSpeakerRef.current || "Host",
            offsetMs: seg.offsetMs || 0,
            blob,
          });
        }
      }
    }

    let fallbackIdx = 2;
    for (const seg of remoteSegmentsRef.current) {
      if (seg.chunks.length > 0) {
        const blob = new Blob(seg.chunks, { type: seg.mimeType || "audio/webm" });
        if (blob.size > 0) {
          tracks.push({
            speakerId: seg.speakerId || `Participant ${fallbackIdx}`,
            offsetMs: seg.offsetMs || 0,
            blob,
          });
          fallbackIdx += 1;
        }
      }
    }

    masterRecorderRef.current = null;
    activeLocalRef.current = null;
    localSegmentsRef.current = [];
    remoteSegmentsRef.current = [];
    activeRemoteByPeerRef.current.clear();
    pendingRemotesRef.current.clear();

    return {
      startedAtIso: startIsoRef.current,
      durationMs,
      masterBlob,
      masterMime,
      tracks,
    };
  }, []);

  const abort = useCallback(() => {
    activeRef.current = false;
    setIsRecording(false);
    try { masterRecorderRef.current?.stop(); } catch { /* ignore */ }
    for (const seg of localSegmentsRef.current) {
      try { seg.recorder?.stop(); } catch { /* ignore */ }
    }
    for (const seg of remoteSegmentsRef.current) {
      try { seg.recorder?.stop(); } catch { /* ignore */ }
    }
    try { keepaliveOscRef.current?.stop(); } catch { /* ignore */ }
    keepaliveOscRef.current = null;
    try { audioCtxRef.current?.close(); } catch { /* ignore */ }
    audioCtxRef.current = null;
    mixDestRef.current = null;
    masterRecorderRef.current = null;
    activeLocalRef.current = null;
    localSegmentsRef.current = [];
    remoteSegmentsRef.current = [];
    activeRemoteByPeerRef.current.clear();
    pendingRemotesRef.current.clear();
  }, []);

  return {
    isRecording,
    elapsedSec,
    startSession,
    startIfNeeded,
    syncClock,
    attachLocalStream,
    setSelfSpeaker,
    attachRemoteStream,
    updatePeerSpeaker,
    detachRemotePeer,
    detachAllRemotePeers,
    finalize,
    abort,
  };
}
