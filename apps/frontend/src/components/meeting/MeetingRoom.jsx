import MultiTrackRoom from './MultiTrackRoom.jsx';
import MultiTrackCall from './call/MultiTrackCall.jsx';
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import { io } from "socket.io-client";
import {
  FiCheck, FiCopy, FiFolder, FiMessageSquare, FiMic, FiMicOff,
  FiPhoneOff, FiSend, FiUser, FiVideo, FiVideoOff,
} from "react-icons/fi";
import { useAuth } from "../conextAPI/authContext";
import { resolveBackendOrigin } from "../../service/backendOrigin";
import { updateProfileApiCall, workspaceApiCall } from "../../service/apiCalls";
import { uploadMultiTrackMedia, mediaError } from "../../service/mediaApi";
import { useMeetingCapture } from "../../hooks/useMeetingCapture";
import { useLiveAudio } from "../../hooks/useLiveAudio.js";
import { useLiveProposals } from "../../hooks/useLiveProposals.js";
import { useSpeaking } from "../../hooks/useSpeaking.js";
import { activeSpeakersSummary } from "./call/callModel.mjs";
import { formatClock } from "../../lib/format";
import { lookupDirectoryName } from "../../lib/memberDirectory";
import { Captions, Maximize2, PanelBottom, PanelRight, Settings, Sparkles } from "lucide-react";
import LivePanel, { SoundToggle } from "./live/LivePanel.jsx";
import LiveToasts from "./live/LiveToasts.jsx";
import { playChime } from "./live/liveSound.js";
import MeetingLayout from "./layout/MeetingLayout.jsx";
import { isPanelVisible, revealPanel, togglePanel } from "./layout/layoutActions.js";
import TranscriptPanel from "./TranscriptPanel.jsx";
import SettingsDialog from "../settings/SettingsDialog.jsx";
import { usePreferences } from "../../preferences/PreferencesProvider";
import { accentVars, TRANSCRIPT_PX } from "../../preferences/prefsModel.js";
import "./MeetingRoom.css";
import "./live/LivePanel.css";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { createIceRecovery, createSocketReconnectPolicy, isIceInitiator } from "./connectionRecovery.js";

const LAYOUT_BUTTONS = [
  { preset: "side", label: "Video left, panel right", Icon: PanelRight },
  { preset: "bottom", label: "Transcript below (subtitles)", Icon: PanelBottom },
  { preset: "focus", label: "Video focus", Icon: Maximize2 },
];

const DEFAULT_ICE_CONFIG = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

function formatSpeakerLabel(email, displayName) {
  const cleanEmail = String(email || "").trim();
  const cleanName = String(displayName || "").trim();
  if (cleanName && cleanEmail && cleanName.toLowerCase() !== cleanEmail.toLowerCase()) {
    return `${cleanName} <${cleanEmail}>`;
  }
  return cleanName || cleanEmail;
}

function initialsFromLabel(name, email) {
  const src = String(name || email || "U").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function RemoteTile({ peer, onSpeakingChange }) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const [hasLiveVideo, setHasLiveVideo] = useState(false);
  const speaking = useSpeaking(peer.stream, Boolean(peer.stream));

  useEffect(() => {
    if (!peer.socketId || !onSpeakingChange) return undefined;
    onSpeakingChange(peer.socketId, speaking);
    return () => onSpeakingChange(peer.socketId, false);
  }, [peer.socketId, speaking, onSpeakingChange]);

  useEffect(() => {
    if (videoRef.current && peer.stream) {
      videoRef.current.srcObject = peer.stream;
    }
    if (audioRef.current && peer.stream) {
      audioRef.current.srcObject = peer.stream;
      audioRef.current.play().catch(() => {});
    }
    if (!peer.stream) {
      setHasLiveVideo(false);
      return undefined;
    }
    const checkTracks = () => {
      const vTracks = peer.stream.getVideoTracks();
      setHasLiveVideo(vTracks.some((t) => t.readyState === "live" && t.enabled && !t.muted));
    };
    checkTracks();
    const timer = window.setInterval(checkTracks, 1000);
    return () => window.clearInterval(timer);
  }, [peer.stream]);

  const title = peer.displayName || peer.name || "Participant";
  const sub = peer.displayName && peer.name && peer.displayName !== peer.name ? peer.name : "";

  return (
    <div className={`video-tile ${speaking ? "is-speaking" : ""}`}>
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={hasLiveVideo ? "" : "video-hidden"}
      />
      <audio ref={audioRef} autoPlay />
      {!hasLiveVideo && (
        <div className="video-tile-placeholder">
          <div className="video-tile-avatar">{initialsFromLabel(peer.displayName, peer.name)}</div>
          <span>{peer.stream ? i18nT("Audio connected · Camera off") : i18nT("Connecting to {title}…", { title })}</span>
        </div>
      )}
      <label title={peer.name || title}>
        {title}
        {sub ? <small>({sub})</small> : null}
        {speaking && <span className="speaking-pill">{i18nT("Talking")}</span>}
      </label>
    </div>
  );
}

function MeetingRoom() {
  const t = useT();
  const { meetingId } = useParams();
  const navigate = useNavigate();
  const { loggedIn, logoutHandle } = useAuth();

  const lobbyVideoRef = useRef(null);
  const localVideoRef = useRef(null);
  const localStreamRef = useRef(null);
  const socketRef = useRef(null);
  const peersRef = useRef(new Map()); // socketId -> { pc, name, displayName, stream, pendingCandidates }
  const iceConfigRef = useRef(DEFAULT_ICE_CONFIG);

  const selfEmailRef = useRef("");
  const displayNameRef = useRef("");
  const initialSavedNameRef = useRef("");
  const directoryRef = useRef({});
  const seenSpeakersRef = useRef(new Set());
  const isHostRef = useRef(true);
  const hostEmailRef = useRef("");
  const projectIdRef = useRef(null);
  const remoteEverJoinedRef = useRef(false);
  const rosterRef = useRef([]);
  const endingRef = useRef(false);
  const capturedRef = useRef(null);

  // Pre-join lobby state — camera and mic are OFF by default so entering the URL never auto-exposes user
  const [inRoom, setInRoom] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [speakingPeers, setSpeakingPeers] = useState(() => new Set());
  const selfSpeaking = useSpeaking(localStreamRef.current, inRoom && micEnabled);
  const handlePeerSpeakingChange = useCallback((socketId, isSpeaking) => {
    setSpeakingPeers((prev) => {
      const has = prev.has(socketId);
      if (has === isSpeaking) return prev;
      const next = new Set(prev);
      if (isSpeaking) next.add(socketId);
      else next.delete(socketId);
      return next;
    });
  }, []);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [selfEmail, setSelfEmail] = useState("");
  const [meetingTitle, setMeetingTitle] = useState("");
  const [projectName, setProjectName] = useState("");
  const [isHostState, setIsHostState] = useState(false);

  const [remotePeers, setRemotePeers] = useState([]);
  const [socketReady, setSocketReady] = useState(false);
  const [audioAvailable, setAudioAvailable] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [messages, setMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const [focusCardId, setFocusCardId] = useState(null);
  const [drawer, setDrawer] = useState(null); // focus layout: null | "llm" | "script"
  const [settingsOpen, setSettingsOpen] = useState(false);
  const chimedKeysRef = useRef(new Set());
  const { prefs, update: updatePrefs, meetingMode } = usePreferences();
  const layout = prefs.meeting.layout;
  const soundOn = prefs.notifications.sound;

  const capture = useMeetingCapture();

  // Load account profile + meeting metadata for pre-join lobby
  useEffect(() => {
    if (!loggedIn) {
      navigate("/login", { replace: true });
      return undefined;
    }
    let cancelled = false;
    workspaceApiCall()
      .then(({ data }) => {
        if (cancelled) return;
        const email = data?.user?.emailId || "";
        const dirSuggestedName = lookupDirectoryName(data?.memberDirectory, email);
        const savedName = data?.user?.displayName || dirSuggestedName || "";
        selfEmailRef.current = email;
        setSelfEmail(email);
        initialSavedNameRef.current = data?.user?.displayName || "";
        displayNameRef.current = savedName;
        setDisplayName(savedName);
        if (data?.memberDirectory) {
          directoryRef.current = { ...directoryRef.current, ...data.memberDirectory };
        }
        const matched = (data?.meetings || []).find((m) => m.meetId === meetingId);
        if (matched) {
          if (matched.name) setMeetingTitle(matched.name);
          const ownerEmail = matched.owner?.emailId || "";
          hostEmailRef.current = ownerEmail;
          const normalizedOwnerEmail = String(ownerEmail).trim().toLowerCase();
          const normalizedEmail = email.trim().toLowerCase();
          const hostFlag = Boolean(normalizedOwnerEmail && normalizedOwnerEmail === normalizedEmail);
          isHostRef.current = hostFlag;
          setIsHostState(hostFlag);
          if (matched.projectId) {
            projectIdRef.current = matched.projectId;
            const proj = (data?.projects || []).find((p) => p.id === matched.projectId);
            if (proj?.name) setProjectName(proj.name);
          }
        }
        // Verify authorization/password requirement directly with backend
        const origin = resolveBackendOrigin();
        axios
          .post(`${origin}/meeting/join`, { meetId: meetingId }, { withCredentials: true })
          .then(() => {
            if (!cancelled) setNeedsPassword(false);
          })
          .catch((err) => {
            if (cancelled) return;
            const status = err?.response?.status;
            const msg = err?.response?.data?.msg;
            if (status === 409 || msg === "Meeting is full") {
              setError(t("Meeting is full"));
            } else if (status === 400 || (status === 403 && !msg?.includes("full"))) {
              setNeedsPassword(true);
            }
          });
      })
      .catch((err) => {
        if (err?.response?.status === 403) {
          logoutHandle();
          navigate("/login", { replace: true });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [loggedIn, logoutHandle, meetingId, navigate]);

  // Warn before closing/reloading browser tab while actively recording a meeting
  useEffect(() => {
    if (!inRoom || !capture.isRecording || finishing) return undefined;
    const onBeforeUnload = (ev) => {
      if (endingRef.current) return;
      ev.preventDefault();
      ev.returnValue = "Meeting recording is active. Use End & Analyze to save the recording.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [inRoom, capture.isRecording, finishing]);

  // Cleanup any open local tracks if unmounting while still in lobby
  useEffect(() => () => {
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  const ensureLocalStreamContainer = () => {
    if (!localStreamRef.current) {
      localStreamRef.current = new MediaStream();
    }
    return localStreamRef.current;
  };

  const attachPreviewVideo = useCallback(() => {
    const stream = localStreamRef.current;
    if (lobbyVideoRef.current && stream) lobbyVideoRef.current.srcObject = stream;
    if (localVideoRef.current && stream) localVideoRef.current.srcObject = stream;
  }, []);

  // Decoupled audio/video acquisition: a locked camera NEVER breaks microphone or recording!
  const toggleTrack = async (kind) => {
    setError("");
    const container = ensureLocalStreamContainer();
    const existing = container.getTracks().find((t) => t.kind === kind && t.readyState === "live");

    if (existing) {
      if (kind === "video" && !inRoom && existing.enabled) {
        // In lobby, turning camera off releases hardware LED immediately
        existing.stop();
        container.removeTrack(existing);
        setCameraEnabled(false);
        return;
      }
      existing.enabled = !existing.enabled;
      if (kind === "audio") {
        setMicEnabled(existing.enabled);
        setAudioAvailable(existing.readyState === "live");
        liveAudio.mute(!existing.enabled);
        if (existing.enabled && inRoom) {
          capture.attachLocalStream(
            container,
            formatSpeakerLabel(selfEmailRef.current, displayNameRef.current),
          );
        }
      } else {
        setCameraEnabled(existing.enabled);
      }
      return;
    }

    // Dynamically acquire ONLY the requested track kind
    try {
      const constraints = kind === "audio" ? { audio: AUDIO_CONSTRAINTS } : { video: true };
      const acquired = await navigator.mediaDevices.getUserMedia(constraints);
      const newTrack = acquired.getTracks()[0];
      if (!newTrack) return;
      container.addTrack(newTrack);
      attachPreviewVideo();

      if (kind === "audio") {
        setMicEnabled(true);
        setAudioAvailable(newTrack.readyState === "live");
        liveAudio.mute(false);
        newTrack.addEventListener("ended", () => {
          setAudioAvailable(Boolean(container.getAudioTracks().some((t) => t.readyState === "live")));
        });
        if (inRoom) {
          capture.attachLocalStream(
            container,
            formatSpeakerLabel(selfEmailRef.current, displayNameRef.current),
          );
        }
      } else {
        setCameraEnabled(true);
      }

      // If already in a WebRTC call, attach track to every peer connection and renegotiate!
      if (inRoom && socketRef.current?.connected) {
        for (const [peerId, entry] of peersRef.current.entries()) {
          try {
            const sender = entry.pc.getSenders().find((s) => s.track?.kind === kind);
            if (sender) {
              await sender.replaceTrack(newTrack);
            } else {
              entry.pc.addTrack(newTrack, container);
              const offer = await entry.pc.createOffer();
              await entry.pc.setLocalDescription(offer);
              socketRef.current.emit("meeting:offer", { to: peerId, offer });
            }
          } catch {
            /* ignore transient peer renegotiation collision */
          }
        }
      }
    } catch {
      if (kind === "video") {
        setCameraEnabled(false);
        setError(t("Camera is busy in another app or unavailable — your audio & recording still work normally."));
      } else {
        setMicEnabled(false);
        setError(t("Microphone permission denied or unavailable. Check browser permissions and HTTPS URL."));
      }
    }
  };

  const handleJoinFromLobby = async (event) => {
    event.preventDefault();
    setError("");
    const cleanName = displayName.trim();
    if (!cleanName) {
      setError(t("Display name cannot be empty spaces"));
      return;
    }
    if (needsPassword && password.trim().length !== 6) {
      setError(t("Provide a valid meeting ID and six-character password"));
      return;
    }
    displayNameRef.current = cleanName;
    if (cleanName && cleanName !== initialSavedNameRef.current) {
      updateProfileApiCall({ displayName: cleanName })
        .then(() => { initialSavedNameRef.current = cleanName; })
        .catch(() => {});
    }

    // Verify membership / password via REST before entering the room
    setVerifying(true);
    try {
      const origin = resolveBackendOrigin();
      await axios.post(
        `${origin}/meeting/join`,
        { meetId: meetingId, password: password ? password.trim() : undefined },
        { withCredentials: true },
      );
      setNeedsPassword(false);
      setInRoom(true);
    } catch (err) {
      const status = err?.response?.status;
      const msg = err?.response?.data?.msg || "Unable to join meeting.";
      if (status === 409 || msg === "Meeting is full") {
        setError(t("Meeting is full"));
      } else if (msg === "You are not authorized to join this meeting.") {
        setError(t("You are not authorized to join this meeting."));
      } else if (!password && (status === 400 || status === 403)) {
        setNeedsPassword(true);
        if (msg === "Provide a valid six-character password") {
          setError(t("Provide a valid meeting ID and six-character password"));
        } else {
          setError(msg);
        }
      } else if (msg === "Incorrect meeting ID or password") {
        setError(t("Incorrect meeting ID or password"));
      } else {
        setError(msg);
      }
    } finally {
      setVerifying(false);
    }
  };

  // Active WebRTC room session (runs only after user clicks "Join meeting" in lobby)
  useEffect(() => {
    if (!loggedIn || !inRoom) return undefined;
    let active = true;
    const origin = resolveBackendOrigin();

    const syncRemoteState = () => {
      if (!active) return;
      const list = [];
      for (const [socketId, entry] of peersRef.current.entries()) {
        list.push({
          socketId,
          name: entry.name || "Participant",
          displayName: entry.displayName || "",
          stream: entry.stream || null,
        });
      }
      setRemotePeers(list);
    };

    const speakerForPeer = (email, nameHint) => {
      const cleanEmail = String(email || "").trim();
      const dirName = lookupDirectoryName(directoryRef.current, cleanEmail);
      const chosenName = String(nameHint || dirName || "").trim();
      const formatted = formatSpeakerLabel(cleanEmail, chosenName);
      if (formatted) seenSpeakersRef.current.add(formatted);
      return formatted;
    };

    // Start room recording clock immediately at t=0 (even if local mic is currently off!)
    const initialSelfLabel = formatSpeakerLabel(selfEmailRef.current, displayNameRef.current);
    if (initialSelfLabel) seenSpeakersRef.current.add(initialSelfLabel);
    capture.startSession(initialSelfLabel, localStreamRef.current);
    setAudioAvailable(Boolean(localStreamRef.current?.getAudioTracks().some((track) => track.readyState === "live")));
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }

    const socket = io(origin, { withCredentials: true, autoConnect: false });
    socketRef.current = socket;
    const reconnectPolicy = createSocketReconnectPolicy();
    let reconnectTimer = null;
    setSocketReady(true);

    const getOrCreatePeer = (remoteSocketId, remoteEmail, remoteDisplayName = "") => {
      let existing = peersRef.current.get(remoteSocketId);
      if (existing) {
        if (remoteEmail && existing.name !== remoteEmail) existing.name = remoteEmail;
        if (remoteDisplayName && existing.displayName !== remoteDisplayName) {
          existing.displayName = remoteDisplayName;
        }
        capture.updatePeerSpeaker(
          remoteSocketId,
          speakerForPeer(existing.name, existing.displayName),
        );
        syncRemoteState();
        return existing;
      }

      const pc = new RTCPeerConnection(iceConfigRef.current);
      const entry = {
        pc,
        name: remoteEmail || "Participant",
        displayName:
          remoteDisplayName ||
          lookupDirectoryName(directoryRef.current, remoteEmail),
        stream: null,
        pendingCandidates: [],
        polite: String(socket.id || "") > String(remoteSocketId || ""),
        makingOffer: false,
      };
      peersRef.current.set(remoteSocketId, entry);
      remoteEverJoinedRef.current = true;
      speakerForPeer(entry.name, entry.displayName);

      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => {
          if (track.readyState === "live") {
            pc.addTrack(track, localStreamRef.current);
          }
        });
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          socket.emit("meeting:ice", { to: remoteSocketId, candidate: ev.candidate });
        }
      };

      pc.ontrack = (ev) => {
        let stream = ev.streams?.[0];
        if (!stream) {
          stream = entry.stream || new MediaStream();
          if (!stream.getTracks().some((t) => t.id === ev.track.id)) {
            stream.addTrack(ev.track);
          }
        } else if (entry.stream && entry.stream !== stream) {
          // Merge dynamically added tracks into existing stream reference if needed
          if (!entry.stream.getTracks().some((t) => t.id === ev.track.id)) {
            entry.stream.addTrack(ev.track);
          }
          stream = entry.stream;
        }
        entry.stream = stream;
        capture.attachRemoteStream(
          remoteSocketId,
          stream,
          speakerForPeer(entry.name, entry.displayName),
        );
        syncRemoteState();
      };

      const isCurrent = () =>
        active && pc.signalingState !== "closed" && peersRef.current.get(remoteSocketId) === entry;
      entry.recovery = createIceRecovery({
        isInitiator: isIceInitiator(socket.id, remoteSocketId),
        restart: async (attempt) => {
          if (!isCurrent()) return;
          console.warn(`[meeting] ICE restart #${attempt} with ${entry.name} (${remoteSocketId})`);
          try {
            const offer = await pc.createOffer({ iceRestart: true });
            await pc.setLocalDescription(offer);
            socket.emit("meeting:offer", { to: remoteSocketId, offer });
          } catch (restartError) {
            console.warn("[meeting] ICE restart offer failed", restartError);
          }
        },
        giveUp: () => {
          if (!isCurrent()) return;
          console.warn(`[meeting] media connection with ${entry.name} (${remoteSocketId}) could not be recovered`);
          closePeer(remoteSocketId);
          setError(t(
            "Lost the audio/video connection with {name}. Your networks may block direct connections; ask the host to configure a TURN server.",
            { name: entry.displayName || entry.name || "a participant" },
          ));
        },
      });

      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if (state !== "connected" && state !== "connecting") {
          console.info(`[meeting] peer ${entry.name} (${remoteSocketId}) connection: ${state}`);
        }
        if (!isCurrent()) {
          entry.recovery.dispose();
          return;
        }
        entry.recovery.onStateChange(state);
      };

      syncRemoteState();
      return entry;
    };

    const closePeer = (remoteSocketId) => {
      const entry = peersRef.current.get(remoteSocketId);
      if (!entry) return;
      entry.recovery?.dispose();
      entry.pc.close();
      capture.detachRemotePeer(remoteSocketId);
      peersRef.current.delete(remoteSocketId);
      syncRemoteState();
    };

    const startSignaling = async () => {
      try {
        const iceRes = await axios.get(`${origin}/meeting/ice-config`, {
          withCredentials: true,
          timeout: 5000,
        });
        if (iceRes.data?.iceServers?.length) {
          iceConfigRef.current = { iceServers: iceRes.data.iceServers };
        }
      } catch {
        /* Fallback to public STUN */
      }
      if (!active) return;
      socket.connect();
    };

    socket.on("connect", () => {
      socket.emit("meeting:join", {
        meetingId,
        displayName: displayNameRef.current,
      });
    });

    socket.on("meeting:error", ({ message }) => {
      setCleaningUp(true);
      for (const entry of peersRef.current.values()) {
        entry.recovery?.dispose();
        entry.pc.close();
      }
      capture.detachAllRemotePeers();
      peersRef.current.clear();
      setRemotePeers([]);
      capture.abort();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      socket.disconnect();
      socketRef.current = null;
      setSocketReady(false);
      setError(message);
      setInRoom(false);
      setCleaningUp(false);
    });

    socket.on("meeting:joined", ({
      meetingId: joinedMeetingId,
      peers = [],
      selfEmail: me,
      selfDisplayName,
      isHost = true,
      hostEmail = "",
      meetingTitle: roomTitle,
      projectId = null,
      roster: roomRoster,
      directory = {},
      recordingStartedAt,
      serverNowMs,
    }) => {
      if (joinedMeetingId && joinedMeetingId !== meetingId) {
        setError(t("The server joined a different meeting room. Please leave and rejoin."));
        capture.abort();
        for (const entry of peersRef.current.values()) {
          entry.recovery?.dispose();
          entry.pc.close();
        }
        peersRef.current.clear();
        setRemotePeers([]);
        socket.disconnect();
        socketRef.current = null;
        setSocketReady(false);
        setInRoom(false);
        return;
      }
      reconnectPolicy.onJoined();
      setReconnecting(false);
      capture.syncClock(recordingStartedAt, serverNowMs);
      isHostRef.current = Boolean(isHost);
      setIsHostState(Boolean(isHost));
      if (hostEmail) hostEmailRef.current = hostEmail;
      if (projectId) projectIdRef.current = projectId;
      if (directory && typeof directory === "object") {
        directoryRef.current = { ...directoryRef.current, ...directory };
      }
      if (roomTitle) setMeetingTitle(roomTitle);
      if (Array.isArray(roomRoster)) rosterRef.current = roomRoster;
      if (me) {
        selfEmailRef.current = me;
        setSelfEmail(me);
      }
      if (selfDisplayName && !displayNameRef.current) {
        displayNameRef.current = selfDisplayName;
        setDisplayName(selfDisplayName);
      }
      const updatedSelfSpeaker = formatSpeakerLabel(
        selfEmailRef.current,
        displayNameRef.current,
      );
      if (updatedSelfSpeaker) {
        seenSpeakersRef.current.add(updatedSelfSpeaker);
        capture.setSelfSpeaker(updatedSelfSpeaker);
      }
      const activePeerIds = new Set(
        peers.map((peer) => peer?.socketId).filter(Boolean),
      );
      for (const [socketId, entry] of peersRef.current.entries()) {
        if (activePeerIds.has(socketId)) continue;
        entry.recovery?.dispose();
        entry.pc.close();
        capture.detachRemotePeer(socketId);
        peersRef.current.delete(socketId);
      }
      syncRemoteState();
      peers.forEach((peer) => {
        if (peer?.socketId) {
          const entry = getOrCreatePeer(peer.socketId, peer.name, peer.displayName);
          if (isIceInitiator(socket.id, peer.socketId) && entry.pc.signalingState === "stable") {
            entry.makingOffer = true;
            entry.pc.createOffer()
              .then(async (offer) => {
                await entry.pc.setLocalDescription(offer);
                socket.emit("meeting:offer", { to: peer.socketId, offer });
              })
              .catch(() => {
                setError(t("Unable to renegotiate audio/video with an existing participant."));
              })
              .finally(() => {
                entry.makingOffer = false;
              });
          }
        }
      });
    });

    socket.on("meeting:peer-joined", async ({ socketId, name, displayName: peerDisp }) => {
      if (!socketId) return;
      const entry = getOrCreatePeer(socketId, name, peerDisp);
      if (!isIceInitiator(socket.id, socketId) || entry.pc.signalingState !== "stable") return;
      try {
        entry.makingOffer = true;
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        socket.emit("meeting:offer", { to: socketId, offer });
      } catch {
        setError(t("Unable to negotiate audio/video with a newly joined participant."));
      } finally {
        entry.makingOffer = false;
      }
    });

    socket.on("meeting:offer", async ({ from, name, displayName: peerDisp, offer }) => {
      if (!from || !offer) return;
      const entry = getOrCreatePeer(from, name, peerDisp);
      try {
        const offerCollision =
          entry.pc.signalingState !== "stable" ||
          entry.makingOffer;
        if (offerCollision && !entry.polite) return;
        if (offerCollision) {
          entry.makingOffer = false;
          await entry.pc.setLocalDescription({ type: "rollback" });
        }
        await entry.pc.setRemoteDescription(new RTCSessionDescription(offer));
        for (const candidate of entry.pendingCandidates.splice(0)) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
        }
        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        socket.emit("meeting:answer", { to: from, answer });
      } catch {
        setError(t("Unable to accept an incoming WebRTC connection offer."));
      }
    });

    socket.on("meeting:answer", async ({ from, name, displayName: peerDisp, answer }) => {
      if (!from || !answer) return;
      const entry = peersRef.current.get(from);
      if (!entry) return;
      if (name && entry.name !== name) entry.name = name;
      if (peerDisp && entry.displayName !== peerDisp) entry.displayName = peerDisp;
      capture.updatePeerSpeaker(from, speakerForPeer(entry.name, entry.displayName));
      try {
        if (entry.pc.signalingState === "have-local-offer") {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(answer));
          for (const candidate of entry.pendingCandidates.splice(0)) {
            await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
          }
        }
      } catch {
        setError(t("Unable to finalize peer media connection."));
      }
    });

    socket.on("meeting:ice", async ({ from, candidate }) => {
      if (!from || !candidate) return;
      const entry = peersRef.current.get(from);
      if (!entry) return;
      try {
        if (entry.pc.remoteDescription) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          entry.pendingCandidates.push(candidate);
        }
      } catch {
        /* Ignore late ICE candidates after reconnect */
      }
    });

    socket.on("meeting:peer-left", ({ socketId }) => {
      if (socketId) closePeer(socketId);
    });

    socket.on("meeting:chat", (message) => {
      setMessages((current) => [...current, message]);
    });

    socket.on("meeting:ended-by-host", ({ mediaId: sharedMediaId }) => {
      if (endingRef.current) return;
      endingRef.current = true;
      capture.abort();
      for (const entry of peersRef.current.values()) {
        entry.pc.close();
      }
      peersRef.current.clear();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      socket.disconnect();
      if (sharedMediaId) {
        navigate(`/media/${sharedMediaId}?tab=analysis`, { replace: true });
      } else {
        navigate("/workspace?view=meetings", { replace: true });
      }
    });

    socket.on("disconnect", (reason) => {
      if (!active || endingRef.current) return;
      console.warn(`[meeting] socket disconnected: ${reason}`);
      const decision = reconnectPolicy.onDisconnect(reason);
      if (decision.action === "auto") {
        setReconnecting(true);
        // DON'T clear peers — Socket.IO will auto-reconnect and meeting:joined will re-sync
      } else if (decision.action === "reconnect") {
        setReconnecting(true);
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (active && !endingRef.current && !socket.connected) socket.connect();
        }, decision.delayMs);
        // DON'T clear peers — we're reconnecting
      } else if (decision.action === "give-up") {
        // Only clear peers when giving up
        for (const entry of peersRef.current.values()) {
          entry.recovery?.dispose();
          entry.pc.close();
        }
        capture.detachAllRemotePeers();
        peersRef.current.clear();
        setRemotePeers([]);
        setReconnecting(false);
        setError(t("Lost connection to the meeting server. Reload the page to rejoin."));
      } else {
        // "none" — intentional disconnect, clean up
        for (const entry of peersRef.current.values()) {
          entry.recovery?.dispose();
          entry.pc.close();
        }
        capture.detachAllRemotePeers();
        peersRef.current.clear();
        setRemotePeers([]);
      }
    });

    socket.on("connect_error", (connectionError) => {
      if (connectionError.message === "Not authorized") {
        logoutHandle();
        navigate("/login", { replace: true });
        setError(t("Your login session expired. Return to login and sign in again."));
      } else {
        setError(t("Unable to connect to the meeting server."));
      }
    });

    startSignaling();
    const peersMap = peersRef.current;
    return () => {
      active = false;
      clearTimeout(reconnectTimer);
      setReconnecting(false);
      setSocketReady(false);
      if (!endingRef.current) {
        capture.abort();
      }
      socket.disconnect();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      for (const entry of peersMap.values()) {
        entry.pc.close();
      }
      peersMap.clear();
    };
  }, [
    capture.abort,
    capture.attachRemoteStream,
    capture.detachAllRemotePeers,
    capture.detachRemotePeer,
    capture.setSelfSpeaker,
    capture.startSession,
    capture.updatePeerSpeaker,
    inRoom,
    loggedIn,
    logoutHandle,
    meetingId,
    navigate,
  ]);

  const liveAudio = useLiveAudio(socketRef, localStreamRef, meetingId, loggedIn && inRoom && socketReady);
  const live = useLiveProposals(socketRef, meetingId, loggedIn && inRoom && socketReady);
  const { notifications, unseen } = live.state;
  const { markSeen } = live;

  // Chime once per new/updated proposal notification.
  useEffect(() => {
    const fresh = notifications.filter((n) => !chimedKeysRef.current.has(n.key));
    fresh.forEach((n) => chimedKeysRef.current.add(n.key));
    if (fresh.length && soundOn) playChime();
  }, [notifications, soundOn]);

  const llmVisible = isPanelVisible(layout, "llm", drawer);

  // Having the LLM panel on screen counts as having seen every new proposal.
  useEffect(() => {
    if (llmVisible && (unseen.length || notifications.length)) markSeen();
  }, [llmVisible, unseen.length, notifications.length, markSeen]);

  const toggleSound = () => updatePrefs({ notifications: { sound: !soundOn } });
  const updateLayout = useCallback((patch) => updatePrefs({ meeting: { layout: patch } }), [updatePrefs]);

  const showPanel = useCallback((name) => {
    const next = revealPanel(layout, name, drawer);
    if (next.patch) updateLayout(next.patch);
    if (next.drawer !== drawer) setDrawer(next.drawer);
  }, [layout, drawer, updateLayout]);

  const onPanelButton = (name) => {
    const next = togglePanel(layout, name, drawer);
    if (next.patch) updateLayout(next.patch);
    setDrawer(next.drawer);
  };

  const seekSegment = useCallback((segmentId) => {
    showPanel("script");
    // Wait a frame or two so a just-revealed transcript panel is in the DOM.
    window.setTimeout(() => {
      const row = document.querySelector(`.meeting-transcript-rows [data-segment-id="${CSS.escape(segmentId)}"]`);
      if (!row) return;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.add("segment-flash");
      window.setTimeout(() => row.classList.remove("segment-flash"), 2500);
    }, 120);
  }, [showPanel]);

  const viewCard = useCallback((cardId) => {
    showPanel("llm");
    setFocusCardId(cardId);
    window.setTimeout(() => setFocusCardId((current) => (current === cardId ? null : current)), 2500);
  }, [showPanel]);

  // Callback ref: the stage remounts when the layout preset changes, so re-attach the stream.
  const attachLocalVideo = useCallback((el) => {
    localVideoRef.current = el;
    if (el && localStreamRef.current && el.srcObject !== localStreamRef.current) {
      el.srcObject = localStreamRef.current;
    }
  }, []);

  const roomProps = {
    "data-mia-mode": meetingMode,
    style: {
      ...accentVars(prefs.meeting.accent),
      "--mt-transcript-size": `${TRANSCRIPT_PX[prefs.meeting.transcriptSize]}px`,
    },
  };

  const canSynthesizeOnExit = isHostState;

  const uploadCapturedRecording = async (capturedData) => {
    setFinishing(true);
    setUploadFailed(false);
    setUploadPct(0);
    setError("");
    try {
      const stamp = Date.now();
      const masterExt = (capturedData.masterMime || "").includes("audio/") ? "webm" : "webm";
      const masterFile = new File(
        [capturedData.masterBlob],
        `meeting-${meetingId}-${stamp}.${masterExt}`,
        { type: capturedData.masterMime || "video/webm" },
      );
      const speakerFiles = capturedData.tracks.map((track, idx) => ({
        speakerId: track.speakerId,
        offsetMs: track.offsetMs || 0,
        file: new File([track.blob], `speaker-${idx}-${stamp}.webm`, {
          type: track.blob.type || "audio/webm",
        }),
      }));

      const participants = Array.from(
        new Set([...seenSpeakersRef.current, ...rosterRef.current].filter(Boolean)),
      );
      const title =
        meetingTitle ||
        `Meeting ${new Date().toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" })}`;

      const uploaded = await uploadMultiTrackMedia(masterFile, speakerFiles, {
        title,
        invokeLlm: true,
        profile: "deep",
        projectId: projectIdRef.current || undefined,
        meetId: meetingId,
        meetingStartedAt: capturedData.startedAtIso,
        participants,
        onProgress: setUploadPct,
      });
      if (isHostRef.current && socketRef.current?.connected) {
        socketRef.current.emit("meeting:ended-by-host", {
          meetingId,
          mediaId: uploaded.id,
        });
      }
      socketRef.current?.emit("meeting:leave", meetingId);
      socketRef.current?.disconnect();
      navigate(`/media/${uploaded.id}?tab=analysis`, { replace: true });
    } catch (uploadErr) {
      setFinishing(false);
      setUploadFailed(true);
      setError(mediaError(uploadErr));
    }
  };

  const endMeeting = async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setError("");

    if (["RUNNING", "RECONNECTING"].includes(liveAudio.phase)) await liveAudio.stop();
    if (!isHostRef.current) {
      capture.abort();
      socketRef.current?.emit("meeting:leave", meetingId);
      socketRef.current?.disconnect();
      for (const entry of peersRef.current.values()) entry.pc.close();
      peersRef.current.clear();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      navigate("/workspace?view=meetings", { replace: true });
      return;
    }

    const captured = await capture.finalize();

    for (const entry of peersRef.current.values()) {
      entry.pc.close();
    }
    peersRef.current.clear();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());

    const shouldSynthesize =
      isHostRef.current &&
      captured &&
      captured.masterBlob.size > 0 &&
      captured.durationMs >= 1500 &&
      captured.tracks.length > 0;

    if (!shouldSynthesize) {
      socketRef.current?.emit("meeting:leave", meetingId);
      socketRef.current?.disconnect();
      navigate("/workspace?view=meetings");
      return;
    }

    capturedRef.current = captured;
    await uploadCapturedRecording(captured);
  };

  const sendMessage = (event) => {
    event.preventDefault();
    if (!chatText.trim()) return;
    socketRef.current?.emit("meeting:chat", chatText);
    setChatText("");
  };

  const copyText = async (value, label) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedNotice(label);
      window.setTimeout(() => setCopiedNotice(""), 2000);
    } catch {
      /* Clipboard API unavailable */
    }
  };

  if (uploadFailed) {
    return (
      <div className="meeting-room meeting-ending-screen" {...roomProps}>
        <div className="meeting-ending-card">
          <h2>{t("Recording upload failed")}</h2>
          <p style={{ color: "#f87171", marginBottom: 16 }}>{error || t("Unable to save the meeting recording.")}</p>
          <div style={{ display: "flex", gap: 12, justifyContent: "center" }}>
            <button
              type="button"
              className="lobby-back-btn"
              onClick={() => {
                socketRef.current?.emit("meeting:leave", meetingId);
                socketRef.current?.disconnect();
                navigate("/workspace?view=uploads");
              }}
            >
              {t("Leave without saving")}
            </button>
            <button
              type="button"
              className="lobby-join-btn"
              onClick={() => {
                if (capturedRef.current) uploadCapturedRecording(capturedRef.current);
              }}
            >
              {t("Retry upload")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (finishing) {
    return (
      <div className="meeting-room meeting-ending-screen" {...roomProps}>
        <div className="meeting-ending-card">
          <h2>{t("Saving recording & running Gemini 3.5 Flash (HIGH thinking)…")}</h2>
          <p>
            {t("Uploading isolated speaker audio tracks (")}{uploadPct}{t("%), transcribing with local ASR, and synthesizing your project tasks & schedule.")}
          </p>
          <div className="meeting-ending-bar">
            <div style={{ width: `${Math.max(8, uploadPct)}%` }} />
          </div>
        </div>
      </div>
    );
  }

  if (cleaningUp) {
    return (
      <div className="meeting-room meeting-lobby-screen" {...roomProps}>
        <div className="meeting-lobby-card" style={{ textAlign: "center", padding: "40px 20px" }}>
          <h2>{t("Disconnecting…")}</h2>
        </div>
      </div>
    );
  }

  // Pre-join lobby screen: camera & mic start OFF, user confirms display name before joining
  if (!inRoom) {
    return (
      <div className="meeting-room meeting-lobby-screen" {...roomProps}>
        <form className="meeting-lobby-card" onSubmit={handleJoinFromLobby}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <h2>{meetingTitle || i18nT("Ready to join meeting?")}</h2>
            {projectName && (
              <span className="rec-badge" style={{ background: "#233253", borderColor: "#596be4", color: "#dbe4ff" }}>
                <FiFolder /> {projectName}
              </span>
            )}
            {(() => {
              const names = [];
              if (selfSpeaking) names.push(`${selfTitle} ${t("(You)")}`);
              for (const peer of remotePeers) {
                if (speakingPeers.has(peer.socketId)) names.push(peer.displayName || peer.name || "Participant");
              }
              const summary = activeSpeakersSummary(names);
              return summary ? (
                <span className="talking-badge" role="status" aria-live="polite">
                  <FiMic size={12} /> {t("Talking: {names}", { names: summary })}
                </span>
              ) : null;
            })()}
          </div>
          <p className="meeting-lobby-sub">
            {t("Camera and microphone are")} <strong>{t("off by default")}</strong>{t(". Set your display name so teammates and Gemini AI map your voice to")} {selfEmail || i18nT("your Gmail")}.
          </p>

          {error && (
            <div className="meeting-room-error" role="alert" style={{ marginBottom: 14 }}>
              <span>{error}</span>
              <button type="button" onClick={() => setError("")}>×</button>
            </div>
          )}

          <div className="lobby-preview">
            <video
              ref={lobbyVideoRef}
              autoPlay
              muted
              playsInline
              className={cameraEnabled ? "" : "video-hidden"}
            />
            {!cameraEnabled && (
              <div className="video-tile-placeholder">
                <div className="video-tile-avatar">{initialsFromLabel(displayName, selfEmail)}</div>
                <span>{t("Camera is off ·")} {micEnabled ? i18nT("Microphone ready") : i18nT("Microphone muted")}</span>
              </div>
            )}
          </div>

          <label className="lobby-field">
            {t("Your Display Name (mapped to")} {selfEmail || "your account"})
            <input
              required
              pattern=".*\S.*"
              title={t("Display name cannot be empty spaces")}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t("e.g. Minh Trí / Hải Hiên (Cơm Rang)")}
              maxLength={80}
            />
          </label>

          {needsPassword && (
            <label className="lobby-field">
              {t("Meeting password")}
              <input
                type="password"
                required
                minLength={6}
                maxLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("Password")}
              />
            </label>
          )}

          <div className="lobby-toggles">
            <button
              type="button"
              className={`lobby-toggle-btn ${micEnabled ? "active" : ""}`}
              onClick={() => toggleTrack("audio")}
            >
              {micEnabled ? <FiMic /> : <FiMicOff />}
              {micEnabled ? i18nT("Mic: ON") : i18nT("Mic: OFF")}
            </button>
            <button
              type="button"
              className={`lobby-toggle-btn ${cameraEnabled ? "active" : ""}`}
              onClick={() => toggleTrack("video")}
            >
              {cameraEnabled ? <FiVideo /> : <FiVideoOff />}
              {cameraEnabled ? i18nT("Camera: ON") : i18nT("Camera: OFF")}
            </button>
          </div>

          <div className="lobby-actions">
            <button type="button" className="lobby-back-btn" onClick={() => navigate("/workspace?view=meetings")}>
              {t("Back")}
            </button>
            <button type="submit" className="lobby-join-btn" disabled={verifying}>
              {verifying ? i18nT("Verifying…") : t("Join meeting room")}
            </button>
          </div>
        </form>
      </div>
    );
  }

  const tileCount = Math.min(6, 1 + remotePeers.length);
  const selfTitle = displayName || selfEmail || "You";

  const pendingBadge = unseen.length > 0 ? <span className="live-badge">{unseen.length}</span> : null;
  const panels = {
    llm: {
      title: "LLM assistant",
      icon: <Sparkles size={15} />,
      badge: pendingBadge,
      actions: <SoundToggle soundOn={soundOn} onToggle={toggleSound} />,
      content: (
        <LivePanel
          live={live}
          meetingId={meetingId}
          onSeekSegment={seekSegment}
          focusCardId={focusCardId}
          asrRunning={liveAudio.phase === "RUNNING"}
        />
      ),
    },
    script: {
      title: "Transcript",
      icon: <Captions size={15} />,
      badge: null,
      actions: null,
      content: (
        <TranscriptPanel
          liveAudio={liveAudio}
          audioAvailable={audioAvailable}
          subtitles={layout.preset === "bottom"}
        />
      ),
    },
  };
  const scriptVisible = isPanelVisible(layout, "script", drawer);

  return (
    <div className="meeting-room" {...roomProps}>
      <header className="meeting-room-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong>{meetingTitle || i18nT("Live Meeting")}</strong>
            {capture.isRecording && (
              <span className="rec-badge" title={t("Multi-track audio recording active")}>
                <i className="rec-dot" /> {t("REC")} {formatClock(capture.elapsedSec)}
              </span>
            )}
            {projectName && (
              <span className="rec-badge" style={{ background: "#233253", borderColor: "#596be4", color: "#dbe4ff" }}>
                <FiFolder /> {projectName}
              </span>
            )}
            {(() => {
              const names = [];
              if (selfSpeaking) names.push(`${selfTitle} ${t("(You)")}`);
              for (const peer of remotePeers) {
                if (speakingPeers.has(peer.socketId)) names.push(peer.displayName || peer.name || "Participant");
              }
              const summary = activeSpeakersSummary(names);
              return summary ? (
                <span className="talking-badge" role="status" aria-live="polite">
                  <FiMic size={12} /> {t("Talking: {names}", { names: summary })}
                </span>
              ) : null;
            })()}
          </div>
          <span>
            {1 + remotePeers.length} {t("/ 6 connected ·")} {isHostState ? i18nT("Host (saves & analyzes recording)") : i18nT("Participant")}
          </span>
        </div>
        <div className="meeting-header-actions">
          <div className="mt-layout-switch" role="group" aria-label={t("Meeting layout")}>
            {LAYOUT_BUTTONS.map(({ preset, label, Icon }) => (
              <button key={preset} type="button" aria-pressed={layout.preset === preset} title={t(label)} aria-label={t(label)}
                onClick={() => { setDrawer(null); updateLayout({ preset }); }}>
                <Icon size={15} />
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setSettingsOpen(true)} title={t("Appearance settings")} aria-label={t("Appearance settings")}>
            <Settings size={15} />
          </button>
          <button
            type="button"
            onClick={() => copyText(meetingId, "ID")}
            title={t("Copy Meeting ID")}
          >
            {copiedNotice === "ID" ? <FiCheck /> : <FiCopy />}
            {copiedNotice === "ID" ? i18nT("Copied ID") : i18nT("Copy ID")}
          </button>
          <button
            type="button"
            onClick={() => copyText(`${window.location.origin}/meet/${meetingId}`, "LINK")}
            title={t("Copy HTTPS room link")}
          >
            {copiedNotice === "LINK" ? <FiCheck /> : <FiCopy />}
            {copiedNotice === "LINK" ? i18nT("Copied link") : i18nT("Copy link")}
          </button>
        </div>
      </header>

      {reconnecting && (
        <div className="meeting-room-error" role="status">
          <span>{t("Connection to the meeting was interrupted. Reconnecting…")}</span>
        </div>
      )}
      {error && (
        <div className="meeting-room-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} aria-label={t("Dismiss error")}>×</button>
        </div>
      )}

      <MeetingLayout
        layout={layout}
        drawer={drawer}
        onLayoutChange={updateLayout}
        onDrawerChange={setDrawer}
        panels={panels}
        stage={(
          <main className={`video-grid tiles-${tileCount}`}>
            <div className={`video-tile ${selfSpeaking ? "is-speaking" : ""}`}>
              <video
                ref={attachLocalVideo}
                autoPlay
                muted
                playsInline
                className={cameraEnabled ? "" : "video-hidden"}
              />
              {!cameraEnabled && (
                <div className="video-tile-placeholder">
                  <div className="video-tile-avatar">{initialsFromLabel(displayName, selfEmail)}</div>
                  <span>{micEnabled ? i18nT("Camera off · Mic active") : i18nT("Camera off · Mic muted")}</span>
                </div>
              )}
              <label title={selfEmail}>
                {selfTitle} {t("(You)")}
                {displayName && selfEmail ? <small>({selfEmail})</small> : null}
                {selfSpeaking && <span className="speaking-pill">{t("Talking")}</span>}
              </label>
            </div>
            {remotePeers.slice(0, 5).map((peer) => (
              <RemoteTile key={peer.socketId} peer={peer} onSpeakingChange={handlePeerSpeakingChange} />
            ))}
          </main>
        )}
      />
      <LiveToasts live={live} onView={viewCard} hidden={llmVisible || !prefs.notifications.toasts} />
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} initialTab="meeting" />
      {chatOpen && (
        <aside className="meeting-chat" aria-label={t("Meeting chat")}>
          <div className="meeting-chat-header">
            <strong>{t("In-call messages")}</strong>
            <button type="button" onClick={() => setChatOpen(false)} aria-label={t("Close chat")}>×</button>
          </div>
          <div className="meeting-chat-messages">
            {messages.map((message, index) => (
              <div className="meeting-chat-message" key={`${message.timestamp}-${index}`}>
                <strong>{message.displayName || message.name}</strong>
                <span>{message.text}</span>
              </div>
            ))}
            {!messages.length && <p className="meeting-chat-empty">{t("Messages are shared with everyone in this room.")}</p>}
          </div>
          <form className="meeting-chat-form" onSubmit={sendMessage}>
            <input
              value={chatText}
              onChange={(event) => setChatText(event.target.value)}
              placeholder={t("Send a message")}
              aria-label={t("Send a message")}
            />
            <button type="submit" aria-label={t("Send")}><FiSend /></button>
          </form>
        </aside>
      )}

      <footer className="meeting-controls">
        <button
          type="button"
          className={`ctrl-circle ${micEnabled ? "" : "off"}`}
          onClick={() => toggleTrack("audio")}
          aria-label={t("Toggle microphone")}
          title={micEnabled ? i18nT("Mute microphone") : i18nT("Turn on microphone")}
        >
          {micEnabled ? <FiMic /> : <FiMicOff />}
        </button>
        <button
          type="button"
          className={`ctrl-circle ${cameraEnabled ? "" : "off"}`}
          onClick={() => toggleTrack("video")}
          aria-label={t("Toggle camera")}
          title={cameraEnabled ? i18nT("Turn off camera") : i18nT("Turn on camera")}
        >
          {cameraEnabled ? <FiVideo /> : <FiVideoOff />}
        </button>
        <button
          type="button"
          className={`ctrl-circle ${llmVisible ? "is-active" : ""}`}
          onClick={() => onPanelButton("llm")}
          aria-pressed={llmVisible}
          aria-label={unseen.length ? t("LLM assistant, {count} new proposals", { count: unseen.length }) : t("LLM assistant")}
          title={t("Show/hide LLM proposals")}
        >
          <Sparkles size={18} />
          {unseen.length > 0 && <span className="live-badge">{unseen.length}</span>}
        </button>
        <button
          type="button"
          className={`ctrl-circle ${scriptVisible ? "is-active" : ""}`}
          onClick={() => onPanelButton("script")}
          aria-pressed={scriptVisible}
          aria-label={t("Show/hide transcript")}
          title={t("Show/hide transcript")}
        >
          <Captions size={18} />
        </button>
        <button
          type="button"
          className="ctrl-circle"
          onClick={() => setChatOpen((value) => !value)}
          aria-label={t("Toggle chat")}
          title={t("In-call chat")}
        >
          <FiMessageSquare />
        </button>
        <button
          type="button"
          className="leave-pill"
          onClick={endMeeting}
          aria-label={canSynthesizeOnExit ? i18nT("End and analyze meeting") : i18nT("Leave meeting")}
          title={
            canSynthesizeOnExit
              ? i18nT("Save multi-track recording and run Gemini 3.5 Flash HIGH analysis")
              : i18nT("Leave meeting (Host saves the room recording)")
          }
        >
          <FiPhoneOff />
          {canSynthesizeOnExit ? i18nT("End & Analyze") : i18nT("Leave call")}
        </button>
      </footer>
    </div>
  );
}

export default function MeetingRoomEntry() {
  const {meetingId} = useParams();
  const t = useT();
  const [resolved, setResolved] = useState(null);
  const {loggedIn}=useAuth();
  const navigate=useNavigate();
  useEffect(() => {
    if(!loggedIn){navigate('/login');return;}
    const controller = new AbortController();
    fetch(`${resolveBackendOrigin()}/meeting/${meetingId}/capture-mode`, {
      credentials: "include", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw Error("Sign in and check the meeting link.");
      const {meeting_id, mode, media_transport} = await response.json();
      if (meeting_id !== meetingId || !["MULTITRACK", "LEGACY"].includes(mode)) throw Error("Unknown capture mode.");
      setResolved({meetingId, mode, mediaTransport: media_transport});
    }).catch(error => { if (!controller.signal.aborted) setResolved({meetingId, error:error.message}); });
    return () => controller.abort();
  }, [meetingId,loggedIn,navigate]);
  if (resolved?.meetingId !== meetingId) return <p>{t("Loading meeting…")}</p>;
  if (resolved.error) return <p role="alert">{t(resolved.error)}</p>;
  // Multi-track meetings open the call screen; `?qa=1` keeps the ASR team's QA view (MultiTrackRoom).
  if (resolved.mode !== "MULTITRACK") return <MeetingRoom key={meetingId}/>;
  const qa = new URLSearchParams(window.location.search).get("qa") === "1";
  return qa && resolved.mediaTransport !== "daily"
    ? <MultiTrackRoom key={meetingId}/>
    : <MultiTrackCall key={meetingId} mediaTransport={resolved.mediaTransport} openDiagnostics={qa}/>;
}
