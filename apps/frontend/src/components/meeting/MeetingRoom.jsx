import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { io } from "socket.io-client";
import axios from "axios";
import {
  FiCopy, FiMessageSquare, FiMic, FiMicOff,
  FiPhoneOff, FiSend, FiVideo, FiVideoOff,
} from "react-icons/fi";
import { useAuth } from "../conextAPI/authContext";
import { mediaError, uploadMultiTrackMedia } from "../../service/mediaApi";
import { resolveBackendOrigin } from "../../service/backendOrigin";
import { useMeetingCapture } from "../../hooks/useMeetingCapture";
import { useLiveAudio } from "../../hooks/useLiveAudio.js";
import "./MeetingRoom.css";

const backendOrigin = resolveBackendOrigin();

function RemoteVideoTile({ peer }) {
  const videoRef = useRef(null);
  useEffect(() => {
    if (videoRef.current && peer.stream) {
      videoRef.current.srcObject = peer.stream;
    }
  }, [peer.stream]);

  return (
    <div className="video-tile remote-tile">
      <video ref={videoRef} autoPlay playsInline />
      {!peer.stream && <span>Connecting video…</span>}
      <label>{peer.name || "Participant"}</label>
    </div>
  );
}

function MeetingRoom() {
  const { meetingId } = useParams();
  const navigate = useNavigate();
  const { loggedIn, logoutHandle } = useAuth();
  const capture = useMeetingCapture();

  const socketRef = useRef(null);
  // socketId -> { pc: RTCPeerConnection, pendingCandidates: RTCIceCandidateInit[], name: string }
  const peersRef = useRef(new Map());
  const iceServersRef = useRef([
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ]);
  const localVideoRef = useRef(null);
  const localStreamRef = useRef(null);

  const selfEmailRef = useRef("");
  const seenEmailsRef = useRef(new Set());
  const isHostRef = useRef(true);
  const remoteEverJoinedRef = useRef(false);
  const rosterRef = useRef([]);
  const endingRef = useRef(false);

  const [selfEmail, setSelfEmail] = useState("");
  const [meetingTitle, setMeetingTitle] = useState("");
  const [remotePeers, setRemotePeers] = useState([]);
  const [audioAvailable, setAudioAvailable] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [copiedNotice, setCopiedNotice] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);

  const [error, setError] = useState("");
  const [messages, setMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [chatOpen, setChatOpen] = useState(false);

  useEffect(() => {
    if (!loggedIn) {
      navigate("/login", { replace: true });
      return undefined;
    }

    let active = true;
    axios
      .get(`${backendOrigin}/meeting/ice-config`, { withCredentials: true })
      .then((res) => {
        if (res.data?.iceServers?.length) iceServersRef.current = res.data.iceServers;
      })
      .catch(() => {});

    const socket = io(backendOrigin, { withCredentials: true });
    socketRef.current = socket;
    let mediaReady = false;
    const joinWhenReady = () => {
      if (active && mediaReady && socket.connected) socket.emit("meeting:join", meetingId);
    };

    const upsertRemoteTile = (socketId, name, stream = undefined) => {
      if (name) seenEmailsRef.current.add(name);
      setRemotePeers((prev) => {
        const idx = prev.findIndex((item) => item.socketId === socketId);
        if (idx === -1) {
          return [...prev, { socketId, name: name || "Participant", stream: stream || null }];
        }
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          name: name || next[idx].name,
          stream: stream !== undefined ? stream : next[idx].stream,
        };
        return next;
      });
    };

    const removeRemotePeer = (socketId) => {
      const entry = peersRef.current.get(socketId);
      if (entry) {
        entry.pc.close();
        peersRef.current.delete(socketId);
      }
      capture.detachRemotePeer(socketId);
      setRemotePeers((prev) => prev.filter((item) => item.socketId !== socketId));
    };

    const getOrCreatePeer = (peerSocketId, peerName) => {
      let entry = peersRef.current.get(peerSocketId);
      if (entry) {
        if (peerName && peerName !== entry.name) {
          entry.name = peerName;
          capture.setPeerSpeakerId(peerSocketId, peerName);
          upsertRemoteTile(peerSocketId, peerName);
        }
        return entry;
      }

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      entry = { pc, pendingCandidates: [], name: peerName || "Participant" };
      peersRef.current.set(peerSocketId, entry);
      upsertRemoteTile(peerSocketId, entry.name);

      localStreamRef.current?.getTracks().forEach((track) => {
        pc.addTrack(track, localStreamRef.current);
      });

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit("meeting:ice", { to: peerSocketId, candidate: event.candidate });
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0];
        upsertRemoteTile(peerSocketId, entry.name, stream);
        capture.attachRemoteStream(peerSocketId, stream, entry.name);
      };

      return entry;
    };

    const flushCandidates = async (entry) => {
      if (!entry?.pc.remoteDescription) return;
      while (entry.pendingCandidates.length) {
        await entry.pc.addIceCandidate(entry.pendingCandidates.shift());
      }
    };

    const start = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        localStreamRef.current = stream;
        setAudioAvailable(stream.getAudioTracks().some((track) => track.readyState === "live"));
        if (localVideoRef.current) localVideoRef.current.srcObject = stream;
        capture.startIfNeeded(stream, selfEmailRef.current);
      } catch {
        setError("Camera or microphone access is unavailable. On remote links, make sure you open the https:// URL.");
      }
      if (!active) return;
      mediaReady = true;
      joinWhenReady();
    };

    socket.on("connect", joinWhenReady);
    socket.on("meeting:error", ({ message }) => setError(message));

    socket.on("meeting:joined", ({
      peers = [],
      selfEmail: me,
      isHost = true,
      meetingTitle: roomTitle,
      roster: roomRoster,
    }) => {
      isHostRef.current = Boolean(isHost);
      if (me) {
        selfEmailRef.current = me;
        seenEmailsRef.current.add(me);
        setSelfEmail(me);
        capture.setSelfSpeakerId(me);
      }
      if (roomTitle) setMeetingTitle(roomTitle);
      if (Array.isArray(roomRoster) && roomRoster.length) {
        rosterRef.current = roomRoster;
      }
      if (Array.isArray(peers) && peers.length > 0) {
        remoteEverJoinedRef.current = true;
        peers.forEach((peer) => {
          if (peer?.socketId) upsertRemoteTile(peer.socketId, peer.name);
        });
      }
    });

    // Existing room members initiate glare-free 1-to-1 WebRTC offers to each newcomer
    socket.on("meeting:peer-joined", async ({ socketId, name }) => {
      if (!socketId) return;
      remoteEverJoinedRef.current = true;
      const entry = getOrCreatePeer(socketId, name);
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      socket.emit("meeting:offer", { to: socketId, offer });
    });

    socket.on("meeting:offer", async (payload) => {
      const fromId = payload?.from;
      const offer = payload?.offer || payload;
      if (!fromId || !offer) return;
      remoteEverJoinedRef.current = true;
      const entry = getOrCreatePeer(fromId, payload.name);
      await entry.pc.setRemoteDescription(offer);
      await flushCandidates(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      socket.emit("meeting:answer", { to: fromId, answer });
    });

    socket.on("meeting:answer", async (payload) => {
      const fromId = payload?.from;
      const answer = payload?.answer || payload;
      if (!fromId || !answer) return;
      const entry = peersRef.current.get(fromId);
      if (!entry) return;
      if (payload.name) {
        entry.name = payload.name;
        capture.setPeerSpeakerId(fromId, payload.name);
        upsertRemoteTile(fromId, payload.name);
      }
      await entry.pc.setRemoteDescription(answer);
      await flushCandidates(entry);
    });

    socket.on("meeting:ice", async (payload) => {
      const fromId = payload?.from;
      const candidate = payload?.candidate || payload;
      if (!fromId || !candidate) return;
      const entry = peersRef.current.get(fromId);
      if (!entry) return;
      try {
        if (!entry.pc.remoteDescription) {
          entry.pendingCandidates.push(candidate);
          return;
        }
        await entry.pc.addIceCandidate(candidate);
      } catch {
        setError("Unable to establish a peer media connection.");
      }
    });

    socket.on("meeting:peer-left", ({ socketId }) => {
      if (socketId) removeRemotePeer(socketId);
    });

    socket.on("meeting:chat", (message) => {
      setMessages((current) => [...current, message]);
    });

    socket.on("disconnect", () => {
      for (const entry of peersRef.current.values()) {
        entry.pc.close();
      }
      peersRef.current.clear();
      setRemotePeers([]);
    });

    socket.on("connect_error", (connectionError) => {
      if (connectionError.message === "Not authorized") {
        logoutHandle();
        navigate("/login", { replace: true });
        setError("Your login session expired. Return to login and sign in again.");
      } else {
        setError("Unable to connect to the meeting server.");
      }
    });

    start();
    const peersMap = peersRef.current;
    return () => {
      active = false;
      capture.abort();
      socket.emit("meeting:leave", meetingId);
      socket.disconnect();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      for (const entry of peersMap.values()) {
        entry.pc.close();
      }
      peersMap.clear();
    };
  }, [capture, loggedIn, logoutHandle, meetingId, navigate]);

  const liveAudio = useLiveAudio(socketRef, localStreamRef, meetingId, loggedIn);

  const toggleTrack = (kind) => {
    const track = localStreamRef.current?.getTracks().find((item) => item.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    if (kind === "audio") {
      setMicEnabled(track.enabled);
      liveAudio.mute(!track.enabled);
      if (track.enabled) {
        capture.startIfNeeded(localStreamRef.current, selfEmailRef.current);
      }
    }
    if (kind === "video") setCameraEnabled(track.enabled);
  };

  const endMeeting = async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setError("");

    if (liveAudio.phase === "RUNNING") await liveAudio.stop();

    const captured = await capture.finalize();

    socketRef.current?.emit("meeting:leave", meetingId);
    socketRef.current?.disconnect();
    for (const entry of peersRef.current.values()) {
      entry.pc.close();
    }
    peersRef.current.clear();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());

    const shouldSynthesize =
      captured &&
      captured.masterBlob.size > 0 &&
      captured.durationMs >= 1500 &&
      (isHostRef.current || !remoteEverJoinedRef.current);

    if (!shouldSynthesize) {
      navigate("/workspace?view=meetings");
      return;
    }

    setFinishing(true);
    setUploadPct(0);
    try {
      const stamp = Date.now();
      const masterFile = new File(
        [captured.masterBlob],
        `meeting-${meetingId}-${stamp}.webm`,
        { type: "video/webm" },
      );
      const speakerFiles = captured.tracks.map((track, idx) => ({
        speakerId: track.speakerId,
        offsetMs: track.offsetMs,
        file: new File(
          [track.blob],
          `speaker-${idx + 1}-${track.speakerId.replace(/[^a-zA-Z0-9._-]/g, "_")}.webm`,
          { type: "audio/webm" },
        ),
      }));
      const knownPeople = Array.from(
        new Set([...seenEmailsRef.current, ...rosterRef.current].filter(Boolean)),
      );
      const distinctSpeakers = new Set(speakerFiles.map((t) => t.speakerId)).size;
      const created = await uploadMultiTrackMedia(masterFile, speakerFiles, {
        title: meetingTitle || `Meeting ${meetingId.slice(0, 8)}`,
        invokeLlm: true,
        profile: "deep",
        meetingStartedAt: captured.startedAtIso,
        expectedSpeakers: Math.max(distinctSpeakers, knownPeople.length || 1),
        participants: knownPeople,
        onProgress: setUploadPct,
      });
      navigate(`/media/${created.id}?tab=analysis`, { replace: true });
    } catch (err) {
      endingRef.current = false;
      setFinishing(false);
      setError(mediaError(err));
    }
  };

  const copyInviteInfo = () => {
    const inviteText = `Server URL: ${window.location.origin}\nMeeting ID: ${meetingId}`;
    navigator.clipboard?.writeText(inviteText);
    setCopiedNotice("Copied invite!");
    window.setTimeout(() => setCopiedNotice(""), 2500);
  };

  const sendChat = (event) => {
    event.preventDefault();
    if (!chatText.trim()) return;
    socketRef.current?.emit("meeting:chat", chatText);
    setChatText("");
  };

  if (finishing) {
    return (
      <div className="meeting-room meeting-ending-screen" aria-live="polite">
        <div className="meeting-ending-card">
          <h2>Meeting ended — preparing your AI summary & action plan</h2>
          <p>
            Uploading session audio ({uploadPct}%) so ASR and Gemini can synthesize decisions, tasks, and schedule proposals…
          </p>
          <div className="meeting-ending-bar">
            <div style={{ width: `${Math.max(8, uploadPct)}%` }} />
          </div>
        </div>
      </div>
    );
  }

  const tileCount = Math.min(6, 1 + Math.max(1, remotePeers.length));

  return (
    <div className="meeting-room">
      <header className="meeting-room-header">
        <div>
          <strong>{meetingTitle || "Meeting room"}</strong>
          <span>Room ID: {meetingId} · {1 + remotePeers.length}/6 in call</span>
        </div>
        <div className="meeting-header-actions">
          <button type="button" onClick={copyInviteInfo} title="Copy server URL and Meeting ID">
            <FiCopy /> {copiedNotice || "Copy invite"}
          </button>
        </div>
      </header>
      {error && <div className="meeting-room-error" role="alert">{error}</div>}
      <main className={`video-grid tiles-${tileCount}`}>
        {remotePeers.length === 0 ? (
          <div className="video-tile remote-tile">
            <span>Waiting for teammates to join (up to 6 participants)…</span>
            <label>Waiting for participant</label>
          </div>
        ) : (
          remotePeers.map((peer) => (
            <RemoteVideoTile key={peer.socketId} peer={peer} />
          ))
        )}
        <div className="video-tile local-tile">
          <video ref={localVideoRef} autoPlay muted playsInline />
          <label>{selfEmail ? `You (${selfEmail})` : "You"}</label>
        </div>
      </main>
      <aside className="meeting-transcript" aria-label="Live transcript">
        <div><strong>Live transcript</strong> <span role="status">{liveAudio.phase}</span></div>
        <button disabled={!audioAvailable || !["IDLE", "STOPPED"].includes(liveAudio.phase)} onClick={liveAudio.start}>Start ASR</button>
        <button disabled={liveAudio.phase !== "RUNNING"} onClick={liveAudio.stop}>Stop ASR</button>
        {liveAudio.error && <p role="alert">{liveAudio.error}</p>}
        <div className="meeting-transcript-rows" aria-live="polite">
          {liveAudio.rows.map((segment) => <p key={`${segment.meeting_id}:${segment.segment_id}`} data-segment-id={segment.segment_id}>
            <time>{(segment.start_ms / 1000).toFixed(2)}s{segment.end_ms === null ? "" : ` – ${(segment.end_ms / 1000).toFixed(2)}s`}</time>
            <span>{segment.speaker_id || "Speaker unknown"}: {segment.text}</span>
            {!segment.is_final && <em> provisional</em>}
          </p>)}
        </div>
      </aside>
      {chatOpen && (
        <aside className="meeting-chat">
          <div className="meeting-chat-header"><strong>Chat</strong><button onClick={() => setChatOpen(false)}>×</button></div>
          <div className="meeting-chat-messages">
            {messages.map((message, index) => (
              <div className="meeting-chat-message" key={`${message.id}-${message.timestamp}-${index}`}>
                <strong>{message.name}</strong>
                <span>{message.text}</span>
              </div>
            ))}
            {!messages.length && <span className="meeting-chat-empty">No messages yet.</span>}
          </div>
          <form onSubmit={sendChat} className="meeting-chat-form">
            <input value={chatText} onChange={(event) => setChatText(event.target.value)} placeholder="Write a message..." />
            <button aria-label="Send message"><FiSend /></button>
          </form>
        </aside>
      )}
      <footer className="meeting-controls">
        <button aria-label={micEnabled ? "Mute microphone" : "Unmute microphone"} title={micEnabled ? "Mute microphone" : "Unmute microphone"} onClick={() => toggleTrack("audio")}>
          {micEnabled ? <FiMic /> : <FiMicOff />}
        </button>
        <button aria-label={cameraEnabled ? "Turn camera off" : "Turn camera on"} title={cameraEnabled ? "Turn camera off" : "Turn camera on"} onClick={() => toggleTrack("video")}>
          {cameraEnabled ? <FiVideo /> : <FiVideoOff />}
        </button>
        <button aria-label="Open chat" title="Toggle chat" onClick={() => setChatOpen((open) => !open)}>
          <FiMessageSquare />
        </button>
        <button className="leave-button" aria-label="End meeting" title="End meeting" onClick={endMeeting}>
          <FiPhoneOff />
        </button>
      </footer>
    </div>
  );
}

export default MeetingRoom;
