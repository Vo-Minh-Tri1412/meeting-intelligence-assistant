import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { io } from "socket.io-client";
import { FiMic, FiMicOff, FiVideo, FiVideoOff, FiPhoneOff, FiMessageSquare, FiSend } from "react-icons/fi";
import { useAuth } from "../conextAPI/authContext";
import "./MeetingRoom.css";

const socketUrl = `${window.location.protocol}//${window.location.hostname}:8000`;

function MeetingRoom() {
  const { meetingId } = useParams();
  const navigate = useNavigate();
  const { loggedIn, logoutHandle } = useAuth();
  const socketRef = useRef(null);
  const peerRef = useRef(null);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const localStreamRef = useRef(null);
  const [remotePresent, setRemotePresent] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [error, setError] = useState("");
  const [participants, setParticipants] = useState([]);
  const [messages, setMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [chatOpen, setChatOpen] = useState(false);

  useEffect(() => {
    if (!loggedIn) {
      navigate("/login", { replace: true });
      return undefined;
    }

    let active = true;
    const socket = io(socketUrl, { withCredentials: true });
    socketRef.current = socket;
    const pendingCandidates = [];
    let mediaReady = false;
    const joinWhenReady = () => {
      if (active && mediaReady && socket.connected) socket.emit("meeting:join", meetingId);
    };

    const createPeer = () => {
      const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      peerRef.current = peer;
      localStreamRef.current?.getTracks().forEach((track) => {
        peer.addTrack(track, localStreamRef.current);
      });
      peer.onicecandidate = (event) => {
        if (event.candidate) socket.emit("meeting:ice", event.candidate);
      };
      peer.ontrack = (event) => {
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = event.streams[0];
        }
      };
      return peer;
    };

    const flushCandidates = async () => {
      if (!peerRef.current?.remoteDescription) return;
      while (pendingCandidates.length) {
        await peerRef.current.addIceCandidate(pendingCandidates.shift());
      }
    };

    const start = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: true,
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        localStreamRef.current = stream;
        if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      } catch {
        setError("Camera or microphone access is unavailable. You can still join, but video/audio will be disabled.");
      }
      if (!active) return;
      mediaReady = true;
      joinWhenReady();
    };

    socket.on("connect", joinWhenReady);
    socket.on("meeting:error", ({ message }) => setError(message));

    socket.on("meeting:joined", ({ participants: existingParticipants = [] }) => {
      setParticipants(existingParticipants);
    });
    socket.on("meeting:peer-joined", async ({ name }) => {
      setParticipants((current) => current.includes(name) ? current : [...current, name]);
      setRemotePresent(true);
      const peer = peerRef.current || createPeer();
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      socket.emit("meeting:offer", offer);
    });
    socket.on("meeting:offer", async (offer) => {
      setRemotePresent(true);
      const peer = peerRef.current || createPeer();
      await peer.setRemoteDescription(offer);
      await flushCandidates();
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      socket.emit("meeting:answer", answer);
    });
    socket.on("meeting:answer", async (answer) => {
      await peerRef.current?.setRemoteDescription(answer);
      await flushCandidates();
    });
    socket.on("meeting:ice", async (candidate) => {
      try {
        if (!peerRef.current?.remoteDescription) {
          pendingCandidates.push(candidate);
          return;
        }
        await peerRef.current.addIceCandidate(candidate);
      } catch {
        setError("Unable to establish the peer connection.");
      }
    });
    socket.on("meeting:peer-left", () => {
      setParticipants([]);
      setRemotePresent(false);
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
      peerRef.current?.close();
      peerRef.current = null;
    });
    socket.on("meeting:chat", (message) => {
      setMessages((current) => [...current, message]);
    });
    socket.on("disconnect", () => {
      setRemotePresent(false);
      setParticipants([]);
      pendingCandidates.length = 0;
      peerRef.current?.close();
      peerRef.current = null;
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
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
    return () => {
      active = false;
      socket.emit("meeting:leave", meetingId);
      socket.disconnect();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      peerRef.current?.close();
    };
  }, [loggedIn, meetingId, navigate]);

  const toggleTrack = (kind) => {
    const track = localStreamRef.current?.getTracks().find((item) => item.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    if (kind === "audio") setMicEnabled(track.enabled);
    if (kind === "video") setCameraEnabled(track.enabled);
  };

  const leaveMeeting = () => navigate("/workspace");
  const sendChat = (event) => {
    event.preventDefault();
    if (!chatText.trim()) return;
    socketRef.current?.emit("meeting:chat", chatText);
    setChatText("");
  };

  return (
    <div className="meeting-room">
      <header className="meeting-room-header">
        <div><strong>Meeting room</strong><span>{meetingId}</span></div>
        <button onClick={leaveMeeting}>Leave</button>
      </header>
      {error && <div className="meeting-room-error" role="alert">{error}</div>}
      <main className="video-grid">
        <div className="video-tile remote-tile">
          <video ref={remoteVideoRef} autoPlay playsInline />
          {!remotePresent && <span>Waiting for another participant...</span>}
          <label>{participants[0] || "Waiting for participant"}</label>
        </div>
        <div className="video-tile local-tile">
          <video ref={localVideoRef} autoPlay muted playsInline />
          <label>You</label>
        </div>
      </main>
      {chatOpen && <aside className="meeting-chat">
        <div className="meeting-chat-header"><strong>Chat</strong><button onClick={() => setChatOpen(false)}>×</button></div>
        <div className="meeting-chat-messages">
          {messages.map((message, index) => <div className="meeting-chat-message" key={`${message.id}-${message.timestamp}-${index}`}><strong>{message.name}</strong><span>{message.text}</span></div>)}
          {!messages.length && <span className="meeting-chat-empty">No messages yet.</span>}
        </div>
        <form onSubmit={sendChat} className="meeting-chat-form"><input value={chatText} onChange={(event) => setChatText(event.target.value)} placeholder="Write a message..." /><button aria-label="Send message"><FiSend /></button></form>
      </aside>}
      <footer className="meeting-controls">
        <button aria-label={micEnabled ? "Mute microphone" : "Unmute microphone"} onClick={() => toggleTrack("audio")}>{micEnabled ? <FiMic /> : <FiMicOff />}</button>
        <button aria-label={cameraEnabled ? "Turn camera off" : "Turn camera on"} onClick={() => toggleTrack("video")}>{cameraEnabled ? <FiVideo /> : <FiVideoOff />}</button>
        <button aria-label="Open chat" onClick={() => setChatOpen((open) => !open)}><FiMessageSquare /></button>
        <button className="leave-button" aria-label="Leave meeting" onClick={leaveMeeting}><FiPhoneOff /></button>
      </footer>
    </div>
  );
}

export default MeetingRoom;
