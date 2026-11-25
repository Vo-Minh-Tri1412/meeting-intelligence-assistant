import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import { MultiTrackCapture, request } from "../../../hooks/multiTrackCapture.js";
import { resolveBackendOrigin } from "../../../service/backendOrigin";
import { applyLiveStreamingEvents } from "../liveAsrDemoState.mjs";
import { mediaErrorKey, myTurn } from "./callModel.mjs";
import { createDailyTransport, DAILY_BILLING_REQUIRED } from "./dailyTransport.js";

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 } };
const ENDED = ["FINALIZING", "FINALIZED"];

/**
 * One multi-track call. Microphone and camera are independent:
 *  - camera: sent to the other participants only, never recorded;
 *  - microphone on: asks for a speaking grant (`pilot:open-mic`, automatic while a mic slot is free),
 *    records the local mic for the ASR and sends it to the room; mic off flushes and ends the turn.
 */
export function useMultiTrackCall(meetingId, mediaTransport = "mesh") {
  const usesDaily = mediaTransport === "daily";
  const origin = resolveBackendOrigin();
  const socketRef = useRef(null);
  const dailyRef = useRef(null);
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
  const micAttemptRef = useRef(0);
  const liveRef = useRef({ map: new Map(), head: 0, minId: null });

  const [connected, setConnected] = useState(false);
  const [rtcEnabled, setRtcEnabled] = useState(true);
  const [joined, setJoined] = useState(false);
  const [joinVersion, setJoinVersion] = useState(0);
  const [ended, setEnded] = useState(false);
  const [status, setStatus] = useState(null);
  const [peers, setPeers] = useState([]);
  const [dailyParticipants, setDailyParticipants] = useState([]);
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

  // Audio follows the speaking grant. Recording uses the same local mic independently.
  const syncSenders = (p) => {
    for (const tr of p.pc.getTransceivers()) {
      const kind = tr.receiver?.track?.kind;
      if (!kind || tr.stopped) continue;
      const track = kind === "audio" ? sendAudioRef.current : camStreamRef.current?.getVideoTracks()[0] || null;
      if (tr.sender.track !== track) void tr.sender.replaceTrack(track).catch(() => {});
    }
  };
  const syncAll = () => {
    if (usesDaily) dailyRef.current?.sync(sendAudioRef.current, camStreamRef.current?.getVideoTracks()[0] || null);
    else for (const p of peersRef.current.values()) syncSenders(p);
  };
  const stopDaily = () => {
    const transport = dailyRef.current;
    dailyRef.current = null;
    setDailyParticipants([]);
    return transport?.destroy();
  };

  const signal = async (to, payload) => {
    const socket = socketRef.current;
    const peer = peersRef.current.get(to);
    if (!socket?.connected || !peer) return;
    try {
      await request(socket, "pilot:signal", { meeting_id: meetingId, to, signal: payload });
    } catch (error) {
      if (socket.connected && peersRef.current.get(to) === peer
        && error.message !== "Unauthorized signaling recipient") setError(error.message);
    }
  };

  const createPeer = (id, name, initiator) => {
    const existing = peersRef.current.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection(rtcRef.current);
    const p = { id, name, pc, pending: [], incoming: Promise.resolve(), stream: new MediaStream() };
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
      window.clearTimeout(p.restartTimer);
      if (!initiator || !["failed", "disconnected"].includes(pc.connectionState)) return;
      p.restartTimer = window.setTimeout(() => {
        if (peersRef.current.get(id) !== p || pc.signalingState !== "stable") return;
        void sendOffer(p, { iceRestart: true }).catch((error) => {
          if (peersRef.current.get(id) === p) setError(error.message);
        });
      }, pc.connectionState === "failed" ? 0 : 2500);
    };
    peersRef.current.set(id, p);
    refreshPeers();
    return p;
  };

  const sendOffer = async (p, options) => {
    syncSenders(p);
    await p.pc.setLocalDescription(await p.pc.createOffer(options));
    await signal(p.id, { description: p.pc.localDescription.toJSON() });
  };

  const dropPeer = (id) => {
    const peer = peersRef.current.get(id);
    window.clearTimeout(peer?.restartTimer);
    peersRef.current.delete(id);
    peer?.pc.close();
    refreshPeers();
  };
  const dropAllPeers = () => { for (const id of [...peersRef.current.keys()]) dropPeer(id); };

  // ---- Microphone (speaking grant + recording) --------------------------------------------------
  const startSpeaking = useCallback(async (turnId) => {
    if (!wantMicRef.current || startedTurnRef.current === turnId || !micStreamRef.current) return;
    startedTurnRef.current = turnId;
    const socket = socketRef.current;
    const track = micStreamRef.current.getAudioTracks()[0];
    sendAudioRef.current = track;
    syncAll();
    const capture = new MultiTrackCapture(socket, meetingId, (s) => {
      if (captureRef.current !== capture) return;
      setCapturePhase(s.phase);
    });
    captureRef.current = capture;
    try {
      await capture.start(track, turnId);
    } catch {
      if (captureRef.current !== capture) return;
      if (!capture.trackId && socket.connected) {
        void request(socket, "pilot:capture-start-failed", { meeting_id: meetingId, turn_id: turnId })
          .catch(() => {});
      }
    }
  }, [meetingId]);

  const closeMic = useCallback(async ({ keepWanted = false } = {}) => {
    if (closingMicRef.current) return closingMicRef.current;
    const run = (async () => {
      if (!keepWanted) { wantMicRef.current = false; setMicWanted(false); }
      micAttemptRef.current++;
      sendAudioRef.current = null;
      syncAll();
      const capture = captureRef.current;
      const turnId = turnRef.current;
      captureRef.current = null;
      turnRef.current = null;
      startedTurnRef.current = null;
      try {
        if (capture?.trackId && capture.node) {
          setCapturePhase("FLUSHING");
          await capture.stop();
        }
        else if (turnId && socketRef.current?.connected) {
          await request(socketRef.current, "pilot:end-turn", { meeting_id: meetingId, turn_id: turnId });
        }
      } catch {
        // A failed flush must not keep the speaking slot occupied.
        if (turnId && socketRef.current?.connected) {
          await request(socketRef.current, "pilot:end-turn", { meeting_id: meetingId, turn_id: turnId }).catch(() => {});
        }
      }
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

  useEffect(() => {
    const track = micStream?.getAudioTracks()[0];
    if (!track) return undefined;
    const onEnded = () => {
      setError("The microphone disconnected. Turn it on again after reconnecting the device.");
      void closeMic();
    };
    track.addEventListener("ended", onEnded);
    return () => track.removeEventListener("ended", onEnded);
  }, [micStream, closeMic]);

  const openMic = useCallback(async () => {
    const socket = socketRef.current;
    if (!joinedRef.current || !socket?.connected) return; // reopened after (re)join
    const socketId = socket.id;
    const attempt = ++micAttemptRef.current;
    const current = () => attempt === micAttemptRef.current && wantMicRef.current && socket.id === socketId;
    let reply;
    try {
      if (!micStreamRef.current) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
        if (!current()) { stream.getTracks().forEach((track) => track.stop()); return; }
        micStreamRef.current = stream;
        setMicStream(stream);
      }
      reply = await request(socket, "pilot:open-mic", { meeting_id: meetingId });
    } catch (error) {
      if (current()) throw error;
      return;
    }
    if (!current()) {
      if (socket.id === socketId && !wantMicRef.current) {
        await request(socket, "pilot:end-turn", { meeting_id: meetingId, turn_id: reply.turn_id }).catch(() => {});
      }
      return;
    }
    turnRef.current = reply.turn_id;
    if (reply.approved) void startSpeaking(reply.turn_id);
  }, [meetingId, startSpeaking]);

  const toggleMic = useCallback(async () => {
    setError("");
    if (wantMicRef.current) { await closeMic(); return; }
    if (closingMicRef.current) return;
    wantMicRef.current = true;
    setMicWanted(true);
    try { await openMic(); }
    catch (e) { setError(mediaErrorKey(e, "microphone") || e.message || "Microphone unavailable."); await closeMic(); }
  }, [openMic, closeMic]);

  // A waiting request was granted (a slot freed up): start recording.
  useEffect(() => {
    const turn = myTurn(status);
    if (turn?.approvedAt && wantMicRef.current && turnRef.current === turn.turn_id && !startedTurnRef.current) {
      void startSpeaking(turn.turn_id);
    }
  }, [status, startSpeaking]);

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
    const socketId = socket.id;
    const reply = await request(socket, "pilot:join", { meeting_id: meetingId, daily_media: usesDaily });
    if (socket.id !== socketId) return;
    if ((reply.media_transport === "daily") !== usesDaily) throw Error("Reload the meeting to use Daily media.");
    if (usesDaily && !ENDED.includes(reply.status?.phase)) {
      const credential = await request(socket, "pilot:media-token", { meeting_id: meetingId }, 18_000);
      const { default: Daily } = await import("@daily-co/daily-js");
      if (socket.id !== socketId) return;
      await stopDaily();
      if (socket.id !== socketId) return;
      const transport = createDailyTransport(Daily.createCallObject({ allowMultipleCallInstances: true }), {
        onParticipants: setDailyParticipants,
        onLost: (reason) => {
          if (reason === DAILY_BILLING_REQUIRED) {
            setError(reason);
            void closeMic();
            return;
          }
          setError("Daily disconnected. Reconnecting to the meeting…");
          if (joinedRef.current && socket.connected) socket.disconnect().connect();
        },
        onError: () => setError("Daily could not send audio or video. Toggle the device to retry."),
      });
      dailyRef.current = transport;
      try {
        await transport.join(credential);
      } catch (error) {
        if (dailyRef.current === transport) await stopDaily();
        if (socket.id === socketId) throw Error(error.message === DAILY_BILLING_REQUIRED
          ? error.message : "Could not connect to Daily. Try joining again.");
        return;
      }
      if (socket.id !== socketId || dailyRef.current !== transport) return;
      transport.sync(sendAudioRef.current, camStreamRef.current?.getVideoTracks()[0] || null);
    }
    joinedRef.current = true;
    setJoined(true);
    setJoinVersion((version) => version + 1);
    if (!usesDaily) setStatus(reply.status);
    setError("");
    if (ENDED.includes(reply.status?.phase)) { setEnded(true); return reply.status; }
    if (wantMicRef.current) void openMic().catch((e) => { setError(e.message); void closeMic(); });
    return reply.status;
  }, [meetingId, openMic, closeMic, usesDaily]);

  useEffect(() => {
    const socket = io(origin, { withCredentials: true });
    socketRef.current = socket;
    const departed = new Set();
    let retryTimer;
    socket.on("pilot:config", (config) => {
      setRtcEnabled(Boolean(config?.enabled));
      if (config?.rtc) rtcRef.current = config.rtc;
      if (!config?.enabled) return;
      if (!joinedRef.current) { setConnected(true); return; }
      const socketId = socket.id;
      const deadline = Date.now() + 30_000;
      const rejoin = async () => {
        if (!joinedRef.current || socket.id !== socketId) return;
        try {
          await join();
          if (socket.id === socketId) setConnected(true);
        } catch (error) {
          if (socket.id !== socketId) return;
          setError(error.message);
          if (Date.now() < deadline && /already has a connected session|acknowledgement timeout|Could not connect to Daily/.test(error.message)) {
            retryTimer = window.setTimeout(rejoin, 1500);
          } else {
            setError(error.message);
          }
        }
      };
      void rejoin();
    });
    socket.on("pilot:status", (next) => {
      setStatus(next);
      if (joinedRef.current && ENDED.includes(next?.phase)) setEnded(true);
    });
    // Existing members call the newcomer.
    socket.on("pilot:peer-joined", ({ id, name }) => {
      if (usesDaily) return;
      if (departed.has(id) || peersRef.current.has(id)) return;
      const peer = createPeer(id, name, true);
      void sendOffer(peer).catch((error) => {
        if (peersRef.current.get(id) === peer) setError(error.message);
      });
    });
    socket.on("pilot:peer-left", ({ id }) => {
      if (usesDaily) return;
      departed.add(id);
      dropPeer(id);
    });
    socket.on("pilot:signal", ({ from, name, signal: sig }) => {
      if (usesDaily) return;
      if (departed.has(from)) return;
      const p = createPeer(from, name, false);
      p.incoming = p.incoming.then(async () => {
        if (peersRef.current.get(from) !== p) return;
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
      }).catch((error) => {
        if (peersRef.current.get(from) === p) setError(error.message);
      });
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
      window.clearTimeout(retryTimer);
      departed.clear();
      setConnected(false);
      micAttemptRef.current++;
      captureRef.current?.dispose();
      captureRef.current = null;
      sendAudioRef.current = null;
      turnRef.current = null;
      startedTurnRef.current = null;
      setCapturePhase("IDLE");
      void stopDaily();
      dropAllPeers();
      if (reason === "io server disconnect" && joinedRef.current) socket.connect();
    });
    socket.on("connect_error", (e) => setError(e.message));
    return () => {
      window.clearTimeout(retryTimer);
      joinedRef.current = false;
      micAttemptRef.current++;
      const capture = captureRef.current;
      captureRef.current = null;
      capture?.dispose();
      void stopDaily();
      socket.disconnect();
      dropAllPeers();
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, usesDaily]);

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
    joinedRef.current = false;
    await closeMic();
    await stopDaily();
    camStreamRef.current?.getTracks().forEach((t) => t.stop());
    camStreamRef.current = null;
    socketRef.current?.disconnect();
  }, [closeMic]);

  const dailyPeers = useMemo(() => {
    const admitted = new Map((status?.media_peers || []).map((peer) => [peer.userId, peer]));
    return dailyParticipants.flatMap((participant) => {
      const peer = admitted.get(participant.userId);
      return peer ? [{ id: peer.id, name: peer.name, stream: participant.stream }] : [];
    });
  }, [dailyParticipants, status?.media_peers]);

  /** Host: end the meeting for everyone (each client saves its last audio first). */
  const endForAll = useCallback(async () => {
    await request(socketRef.current, "pilot:end", { meeting_id: meetingId }, 15000);
  }, [meetingId]);

  const revokeMic = useCallback((turnId) => request(socketRef.current, "pilot:end-turn", { meeting_id: meetingId, turn_id: turnId }), [meetingId]);
  const bookmark = useCallback(() => request(socketRef.current, "pilot:highlight", { meeting_id: meetingId }), [meetingId]);

  const setModerator = useCallback(async (email, enabled) => {
    const res = await fetch(`${origin}/meeting/${meetingId}/moderators`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ participant_id: email, enabled }),
    });
    if (!res.ok) throw new Error("Could not change the moderator role.");
  }, [meetingId, origin]);

  return {
    origin, socketRef, connected, rtcEnabled, joined, joinVersion, ended, status, peers: usesDaily ? dailyPeers : peers, transcript, asrProgress, loadTranscriptSegment,
    micWanted, micStream, camOn, camStream, capturePhase, error, setError, notice, setNotice,
    join, toggleMic, toggleCam, leave, endForAll, revokeMic, setModerator, bookmark,
    turn: myTurn(status),
  };
}
