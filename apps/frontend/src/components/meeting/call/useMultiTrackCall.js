import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { MultiTrackCapture, request } from "../../../hooks/multiTrackCapture.js";
import { resolveBackendOrigin } from "../../../service/backendOrigin";
import { applyLiveStreamingEvents } from "../liveAsrDemoState.mjs";
import { mediaErrorKey, myTurn } from "./callModel.mjs";

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 } };
const ENDED = ["FINALIZING", "FINALIZED"];

/**
 * One multi-track call. Microphone and camera are independent:
 *  - camera: sent to the other participants only, never recorded;
 *  - microphone on: asks for a speaking grant (`pilot:open-mic`, automatic while a mic slot is free),
 *    records the local mic for the ASR and sends it to the room; mic off flushes and ends the turn.
 */
export function useMultiTrackCall(meetingId) {
  const origin = resolveBackendOrigin();
  const socketRef = useRef(null);
  const peersRef = useRef(new Map());
  const rtcRef = useRef({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  const micStreamRef = useRef(null);
  const camStreamRef = useRef(null);
  const sendAudioRef = useRef(null);
  const captureRef = useRef(null);
  const turnRef = useRef(null);
  const startedTurnRef = useRef(null);
  const wantMicRef = useRef(false);
  const joinedRef = useRef(false);
  const closingMicRef = useRef(null);
  const liveRef = useRef({ map: new Map(), head: 0, minId: null });

  const [connected, setConnected] = useState(false);
  const [rtcEnabled, setRtcEnabled] = useState(true);
  const [joined, setJoined] = useState(false);
  const [joinVersion, setJoinVersion] = useState(0);
  const [ended, setEnded] = useState(false);
  const [status, setStatus] = useState(null);
  const [peers, setPeers] = useState([]);
  const [micWanted, setMicWanted] = useState(false);
  const [micStream, setMicStream] = useState(null);
  const [camOn, setCamOn] = useState(false);
  const [camStream, setCamStream] = useState(null);
  const [capturePhase, setCapturePhase] = useState("IDLE");
  const [transcript, setTranscript] = useState([]);
  const [asrProgress, setAsrProgress] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // ---- WebRTC -----------------------------------------------------------------------------------
  const refreshPeers = () => setPeers([...peersRef.current.values()].map((p) => ({ id: p.id, name: p.name, stream: p.stream })));

  // Push the current local tracks into one peer connection (audio only while recording).
  const syncSenders = (p) => {
    for (const tr of p.pc.getTransceivers()) {
      const kind = tr.receiver?.track?.kind;
      if (!kind || tr.stopped) continue;
      const track = kind === "audio" ? sendAudioRef.current : camStreamRef.current?.getVideoTracks()[0] || null;
      if (tr.sender.track !== track) void tr.sender.replaceTrack(track).catch(() => {});
    }
  };
  const syncAll = () => { for (const p of peersRef.current.values()) syncSenders(p); };

  const signal = (to, payload) => request(socketRef.current, "pilot:signal", { meeting_id: meetingId, to, signal: payload })
    .catch((e) => setError(e.message));

  const createPeer = (id, name, initiator) => {
    const existing = peersRef.current.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection(rtcRef.current);
    const p = { id, name, pc, pending: [], stream: new MediaStream() };
    // The side that sends the offer declares one audio + one video line; the answerer adopts them.
    if (initiator) {
      pc.addTransceiver("audio", { direction: "sendrecv" });
      pc.addTransceiver("video", { direction: "sendrecv" });
    }
    pc.ontrack = (event) => {
      const tracks = p.stream.getTracks().filter((t) => t.kind !== event.track.kind);
      p.stream = new MediaStream([...tracks, event.track]);
      refreshPeers();
    };
    pc.onicecandidate = (event) => { if (event.candidate) void signal(id, { candidate: event.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" && initiator) {
        pc.restartIce?.();
        void sendOffer(p).catch(() => {});
      }
    };
    peersRef.current.set(id, p);
    refreshPeers();
    return p;
  };

  const sendOffer = async (p) => {
    syncSenders(p);
    await p.pc.setLocalDescription(await p.pc.createOffer());
    await signal(p.id, { description: p.pc.localDescription.toJSON() });
  };

  const dropPeer = (id) => {
    peersRef.current.get(id)?.pc.close();
    peersRef.current.delete(id);
    refreshPeers();
  };
  const dropAllPeers = () => { for (const id of [...peersRef.current.keys()]) dropPeer(id); };

  // ---- Microphone (speaking grant + recording) --------------------------------------------------
  const startCapture = useCallback(async (turnId) => {
    if (!wantMicRef.current || startedTurnRef.current === turnId || !micStreamRef.current) return;
    startedTurnRef.current = turnId;
    const capture = new MultiTrackCapture(socketRef.current, meetingId, (s) => {
      setCapturePhase(s.phase);
      if (s.phase === "FAILED") setError(s.error || "Recording stopped unexpectedly.");
    });
    captureRef.current = capture;
    const track = micStreamRef.current.getAudioTracks()[0];
    await capture.start(track, turnId);
    sendAudioRef.current = track;
    syncAll();
  }, [meetingId]);

  const closeMic = useCallback(async ({ keepWanted = false } = {}) => {
    if (closingMicRef.current) return closingMicRef.current;
    const run = (async () => {
      if (!keepWanted) { wantMicRef.current = false; setMicWanted(false); }
      sendAudioRef.current = null;
      syncAll();
      const capture = captureRef.current;
      const turnId = turnRef.current;
      captureRef.current = null;
      turnRef.current = null;
      startedTurnRef.current = null;
      try {
        if (capture?.trackId) await capture.stop();
        else if (turnId && socketRef.current?.connected) {
          await request(socketRef.current, "pilot:end-turn", { meeting_id: meetingId, turn_id: turnId });
        }
      } catch { /* the server ends the turn on flush failure / disconnect anyway */ }
      finally {
        capture?.dispose();
        micStreamRef.current?.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
        setMicStream(null);
        setCapturePhase("IDLE");
      }
    })();
    closingMicRef.current = run;
    try { await run; } finally { closingMicRef.current = null; }
  }, [meetingId]);

  const openMic = useCallback(async () => {
    if (!joinedRef.current || !socketRef.current?.connected) return; // reopened after (re)join
    if (!micStreamRef.current) {
      micStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
      setMicStream(micStreamRef.current);
    }
    const reply = await request(socketRef.current, "pilot:open-mic", { meeting_id: meetingId });
    turnRef.current = reply.turn_id;
    if (reply.approved) await startCapture(reply.turn_id);
  }, [meetingId, startCapture]);

  const toggleMic = useCallback(async () => {
    setError("");
    if (wantMicRef.current) { await closeMic(); return; }
    wantMicRef.current = true;
    setMicWanted(true);
    try { await openMic(); }
    catch (e) { setError(mediaErrorKey(e, "microphone") || e.message || "Microphone unavailable."); await closeMic(); }
  }, [openMic, closeMic]);

  // A waiting request was granted (a slot freed up): start recording.
  useEffect(() => {
    const turn = myTurn(status);
    if (turn?.approvedAt && wantMicRef.current && turnRef.current === turn.turn_id && !startedTurnRef.current) {
      void startCapture(turn.turn_id).catch((e) => { setError(e.message); void closeMic(); });
    }
  }, [status, startCapture, closeMic]);

  // ---- Camera -----------------------------------------------------------------------------------
  const toggleCam = useCallback(async () => {
    setError("");
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
      setCamStream(null);
      setCamOn(false);
      syncAll();
      return;
    }
    try {
      camStreamRef.current = await navigator.mediaDevices.getUserMedia({ video: VIDEO });
      setCamStream(camStreamRef.current);
      setCamOn(true);
      syncAll();
    } catch (e) {
      setError(mediaErrorKey(e, "camera") || e.message || "Camera unavailable.");
    }
  }, []);

  // ---- Socket + room ----------------------------------------------------------------------------
  const join = useCallback(async () => {
    const socket = socketRef.current;
    if (!socket?.connected) throw new Error("Not connected to the server yet.");
    const reply = await request(socket, "pilot:join", { meeting_id: meetingId });
    joinedRef.current = true;
    setJoined(true);
    setJoinVersion((version) => version + 1);
    setStatus(reply.status);
    if (ENDED.includes(reply.status?.phase)) { setEnded(true); return reply.status; }
    if (wantMicRef.current) void openMic().catch((e) => { setError(e.message); void closeMic(); });
    return reply.status;
  }, [meetingId, openMic, closeMic]);

  useEffect(() => {
    const socket = io(origin, { withCredentials: true });
    socketRef.current = socket;
    socket.on("connect", () => {
      setConnected(true);
      // Rejoin after a network drop or a server-side refresh (e.g. role change).
      if (joinedRef.current) void join().catch((e) => setError(e.message));
    });
    socket.on("pilot:config", (config) => {
      setRtcEnabled(Boolean(config?.enabled));
      if (config?.rtc) rtcRef.current = config.rtc;
    });
    socket.on("pilot:status", (next) => {
      setStatus(next);
      if (joinedRef.current && ENDED.includes(next?.phase)) setEnded(true);
    });
    // Existing members call the newcomer.
    socket.on("pilot:peer-joined", ({ id, name }) => { void sendOffer(createPeer(id, name, true)).catch((e) => setError(e.message)); });
    socket.on("pilot:peer-left", ({ id }) => dropPeer(id));
    socket.on("pilot:signal", async ({ from, name, signal: sig }) => {
      try {
        const p = createPeer(from, name, false);
        if (sig.description) {
          await p.pc.setRemoteDescription(sig.description);
          for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c);
          if (sig.description.type === "offer") {
            for (const tr of p.pc.getTransceivers()) if (!tr.stopped) tr.direction = "sendrecv";
            syncSenders(p);
            await p.pc.setLocalDescription(await p.pc.createAnswer());
            await signal(from, { description: p.pc.localDescription.toJSON() });
          }
        } else if (sig.candidate) {
          if (p.pc.remoteDescription) await p.pc.addIceCandidate(sig.candidate);
          else if (p.pending.length < 64) p.pending.push(sig.candidate);
        }
      } catch (e) { setError(e.message); }
    });
    // The host (or a moderator) turned my microphone off.
    socket.on("pilot:turn-ended", ({ turn_id }) => {
      if (wantMicRef.current && turn_id === turnRef.current) {
        setNotice("Your microphone was turned off by the host.");
        void closeMic();
      }
    });
    // The host ended the meeting: save the last audio, then leave.
    socket.on("pilot:flush-request", () => { void closeMic().finally(() => setEnded(true)); });
    socket.on("disconnect", (reason) => {
      setConnected(false);
      captureRef.current?.dispose();
      captureRef.current = null;
      sendAudioRef.current = null;
      turnRef.current = null;
      startedTurnRef.current = null;
      setCapturePhase("IDLE");
      dropAllPeers();
      if (reason === "io server disconnect" && joinedRef.current) socket.connect();
    });
    socket.on("connect_error", (e) => setError(e.message));
    return () => {
      joinedRef.current = false;
      captureRef.current?.dispose();
      socket.disconnect();
      dropAllPeers();
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId]);

  // Backup status refresh + live transcript (everyone in the call may read it).
  const mergeTranscript = useCallback((data) => {
    const current = liveRef.current;
    const next = applyLiveStreamingEvents(current.map, data, current.head, current.minId);
    liveRef.current = { map: next.map, head: next.head, minId: next.minId };
    setTranscript(next.ordered);
  }, []);

  const loadTranscriptSegment = useCallback(async (id) => {
    const existing = [...liveRef.current.map.values()].find(({ segment_id }) => segment_id === id);
    if (existing) return existing.disposition !== "RETRACTED";
    const response = await fetch(`${origin}/pilot/${meetingId}/streaming?segment_id=${encodeURIComponent(id)}`, {
      credentials: "include",
    });
    if (!response.ok || !joinedRef.current) return false;
    const data = await response.json();
    if (!data.segments?.some((segment) => segment.segment_id === id && segment.disposition !== "RETRACTED")) return false;
    mergeTranscript(data);
    return true;
  }, [origin, meetingId, mergeTranscript]);

  useEffect(() => {
    if (!joined || ended) return undefined;
    let active = true;
    const tick = async () => {
      try {
        const st = await fetch(`${origin}/pilot/${meetingId}/status`, { credentials: "include" });
        if (active && st.ok) setStatus(await st.json());
        const live = liveRef.current;
        const q = live.head > 0 ? `?since_id=${live.head}&limit=200` : "?limit=200";
        const sr = await fetch(`${origin}/pilot/${meetingId}/streaming${q}`, { credentials: "include" });
        if (active && sr.ok) {
          const data = await sr.json();
          setAsrProgress(data.progress || []);
          mergeTranscript(data);
        }
      } catch { /* next tick retries */ }
    };
    void tick();
    const timer = window.setInterval(tick, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [joined, ended, meetingId, origin, mergeTranscript]);

  // ---- Leaving ----------------------------------------------------------------------------------
  const leave = useCallback(async () => {
    await closeMic();
    joinedRef.current = false;
    camStreamRef.current?.getTracks().forEach((t) => t.stop());
    camStreamRef.current = null;
    socketRef.current?.disconnect();
  }, [closeMic]);

  /** Host: end the meeting for everyone (each client saves its last audio first). */
  const endForAll = useCallback(async () => {
    await request(socketRef.current, "pilot:end", { meeting_id: meetingId }, 15000);
  }, [meetingId]);

  const revokeMic = useCallback((turnId) => request(socketRef.current, "pilot:end-turn", { meeting_id: meetingId, turn_id: turnId }), [meetingId]);

  const setModerator = useCallback(async (email, enabled) => {
    const res = await fetch(`${origin}/meeting/${meetingId}/moderators`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ participant_id: email, enabled }),
    });
    if (!res.ok) throw new Error("Could not change the moderator role.");
  }, [meetingId, origin]);

  return {
    origin, socketRef, connected, rtcEnabled, joined, joinVersion, ended, status, peers, transcript, asrProgress, loadTranscriptSegment,
    micWanted, micStream, camOn, camStream, capturePhase, error, setError, notice, setNotice,
    join, toggleMic, toggleCam, leave, endForAll, revokeMic, setModerator,
    turn: myTurn(status),
  };
}
