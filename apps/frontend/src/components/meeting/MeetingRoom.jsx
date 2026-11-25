import MultiTrackRoom from './MultiTrackRoom.jsx';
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
import { createSocketReconnectPolicy } from "./connectionRecovery.js";
import { connectMediasoupMedia } from "./mediasoupMedia.js";
import { useSpeakingIndicator } from "../../hooks/useSpeakingIndicator.js";

const LAYOUT_BUTTONS = [
  { preset: "side", label: "Video left, panel right", Icon: PanelRight },
  { preset: "bottom", label: "Transcript below (subtitles)", Icon: PanelBottom },
  { preset: "focus", label: "Video focus", Icon: Maximize2 },
];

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

function RemoteTile({
  peer,
  remoteAudioElementsRef,
  onAudioPlaybackBlocked,
  onAudioPlaybackError,
}) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const [hasLiveVideo, setHasLiveVideo] = useState(false);
  const isSpeaking = useSpeakingIndicator(peer.stream);
  const setAudioElement = useCallback((element) => {
    if (audioRef.current) remoteAudioElementsRef.current.delete(audioRef.current);
    audioRef.current = element;
    if (element) remoteAudioElementsRef.current.add(element);
  }, [remoteAudioElementsRef]);

  useEffect(() => {
    let active = true;
    const stream = peer.stream;
    const audio = audioRef.current;
    const attemptAudioPlayback = () => {
      if (!audio || !stream || !stream.getAudioTracks().some((track) => track.readyState === "live")) return;
      void audio.play().catch((error) => {
        if (!active) return;
        if (error?.name === "NotAllowedError") onAudioPlaybackBlocked();
        else if (error?.name !== "AbortError") onAudioPlaybackError(error);
      });
    };
    if (videoRef.current && peer.stream) {
      videoRef.current.srcObject = peer.stream;
    }
    if (audio && stream) {
      audio.srcObject = stream;
      stream.addEventListener("addtrack", attemptAudioPlayback);
      attemptAudioPlayback();
    }
    if (!peer.stream) {
      setHasLiveVideo(false);
      return () => {
        active = false;
        stream?.removeEventListener("addtrack", attemptAudioPlayback);
      };
    }
    const checkTracks = () => {
      const vTracks = peer.stream.getVideoTracks();
      setHasLiveVideo(vTracks.some((t) => t.readyState === "live" && t.enabled && !t.muted));
    };
    checkTracks();
    const timer = window.setInterval(checkTracks, 1000);
    return () => {
      active = false;
      stream?.removeEventListener("addtrack", attemptAudioPlayback);
      window.clearInterval(timer);
    };
  }, [peer.stream, onAudioPlaybackBlocked, onAudioPlaybackError]);

  const title = peer.displayName || peer.name || "Participant";
  const sub = peer.displayName && peer.name && peer.displayName !== peer.name ? peer.name : "";

  return (
    <div className={`video-tile${isSpeaking ? " speaking" : ""}`}>
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={hasLiveVideo ? "" : "video-hidden"}
      />
      <audio ref={setAudioElement} autoPlay />
      {!hasLiveVideo && (
        <div className="video-tile-placeholder">
          <div className="video-tile-avatar">{initialsFromLabel(peer.displayName, peer.name)}</div>
          <span>{peer.stream ? i18nT("Audio connected · Camera off") : i18nT("Connecting to {title}…", { title })}</span>
        </div>
      )}
      <label title={peer.name || title}>
        {title}
        {sub ? <small>({sub})</small> : null}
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
  const mediaClientRef = useRef(null);
  const peersRef = useRef(new Map()); // identity -> { name, displayName, stream }
  const remoteAudioElementsRef = useRef(new Set());
  const closeMediaConnection = useCallback(() => {
    mediaClientRef.current?.close();
    mediaClientRef.current = null;
  }, []);

  const selfEmailRef = useRef("");
  const displayNameRef = useRef("");
  const initialSavedNameRef = useRef("");
  const directoryRef = useRef({});
  const seenSpeakersRef = useRef(new Set());
  const isHostRef = useRef(true);
  const hostEmailRef = useRef("");
  const projectIdRef = useRef(null);
  const rosterRef = useRef([]);
  const endingRef = useRef(false);
  const capturedRef = useRef(null);

  // Pre-join lobby state — camera and mic are OFF by default so entering the URL never auto-exposes user
  const [inRoom, setInRoom] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [selfEmail, setSelfEmail] = useState("");
  const [meetingTitle, setMeetingTitle] = useState("");
  const [projectName, setProjectName] = useState("");
  const [isHostState, setIsHostState] = useState(false);

  const [remotePeers, setRemotePeers] = useState([]);
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);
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
  const onAudioPlaybackBlocked = useCallback(() => setAudioPlaybackBlocked(true), []);
  const onAudioPlaybackError = useCallback((playbackError) => {
    setError(`${i18nT("Remote audio playback failed.")} ${playbackError?.message || ""}`.trim());
  }, []);
  const enableMeetingAudio = useCallback(async () => {
    const results = await Promise.allSettled(
      [...remoteAudioElementsRef.current].map((audio) => audio.play()),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      setError(`${i18nT("Could not start meeting audio.")} ${failed.reason?.message || ""}`.trim());
      return;
    }
    setAudioPlaybackBlocked(false);
  }, []);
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
  const isSelfSpeaking = useSpeakingIndicator(localStreamRef.current, micEnabled);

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
    let newTrack;
    try {
      const constraints = kind === "audio" ? { audio: AUDIO_CONSTRAINTS } : { video: true };
      const acquired = await navigator.mediaDevices.getUserMedia(constraints);
      newTrack = acquired.getTracks()[0];
      if (!newTrack) return;
    } catch {
      if (kind === "video") {
        setCameraEnabled(false);
        setError(t("Camera is busy in another app or unavailable — your audio & recording still work normally."));
      } else {
        setMicEnabled(false);
        setError(t("Microphone permission denied or unavailable. Check browser permissions and HTTPS URL."));
      }
      return;
    }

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

    try {
      if (inRoom && mediaClientRef.current) {
        await mediaClientRef.current.produceTrack(newTrack, {
          source: kind === "audio" ? "microphone" : "camera",
        });
      }
    } catch (publishError) {
      container.removeTrack(newTrack);
      newTrack.stop();
      if (kind === "video") {
        setCameraEnabled(false);
      } else {
        setMicEnabled(false);
        setAudioAvailable(false);
      }
      setError(publishError.message || t("Unable to publish media to the meeting server."));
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
      setRemotePeers([...peersRef.current.entries()].map(([identity, entry]) => ({
        socketId: identity,
        name: entry.name || "Participant",
        displayName: entry.displayName || "",
        stream: entry.stream || null,
      })));
    };

    const speakerForPeer = (identity, nameHint) => {
      const email = String(identity || "").trim();
      const display = String(nameHint || lookupDirectoryName(directoryRef.current, email) || "").trim();
      const formatted = formatSpeakerLabel(email, display);
      if (formatted) seenSpeakersRef.current.add(formatted);
      return formatted;
    };

    const upsertRemoteParticipant = (participant) => {
      const identity = participant.identity;
      let entry = peersRef.current.get(identity);
      if (!entry) {
        entry = {
          name: identity,
          displayName: participant.name || lookupDirectoryName(directoryRef.current, identity),
          stream: new MediaStream(),
        };
        peersRef.current.set(identity, entry);
      } else if (participant.name) {
        entry.displayName = participant.name;
      }
      capture.updatePeerSpeaker(identity, speakerForPeer(identity, entry.displayName));
      return entry;
    };

    const attachRemoteTrack = (track, participant) => {
      const entry = upsertRemoteParticipant(participant);
      const mediaTrack = track;
      if (mediaTrack && !entry.stream.getTracks().some((current) => current.id === mediaTrack.id)) {
        entry.stream.addTrack(mediaTrack);
      }
      capture.attachRemoteStream(
        participant.identity,
        entry.stream,
        speakerForPeer(participant.identity, entry.displayName),
      );
      syncRemoteState();
    };

    const removeRemoteTrack = (track, participant) => {
      const entry = peersRef.current.get(participant.identity);
      const mediaTrack = track;
      if (!entry || !mediaTrack) return;
      entry.stream.removeTrack(mediaTrack);
      if (entry.stream.getTracks().length) {
        capture.attachRemoteStream(
          participant.identity,
          entry.stream,
          speakerForPeer(participant.identity, entry.displayName),
        );
      } else {
        capture.detachRemotePeer(participant.identity);
      }
      syncRemoteState();
    };

    const closeRemoteParticipant = (identity) => {
      if (!peersRef.current.delete(identity)) return;
      capture.detachRemotePeer(identity);
      syncRemoteState();
    };

    const connectMedia = async (media, socket) => {
      if (!active || !media?.routerRtpCapabilities) {
        throw Error("The meeting media server did not provide router capabilities.");
      }
      if (mediaClientRef.current) return;
      const connection = await connectMediasoupMedia(socket, {
        onRemoteTrack: ({ identity, displayName, track }) => {
          attachRemoteTrack(track, { identity, name: displayName, displayName });
        },
        onRemoteTrackClosed: ({ identity, track }) => {
          removeRemoteTrack(track, { identity });
        },
        onRemotePeerLeft: ({ identity }) => closeRemoteParticipant(identity),
        onConnectionState: (state) => {
          if (!active) return;
          setReconnecting(state === "connecting" || state === "disconnected");
          if (state === "failed" && !endingRef.current) {
            setError(t("The meeting media connection ended. Rejoin the meeting to continue."));
          }
        },
        onError: (mediaError) => setError(mediaError.message),
      });
      if (!active) {
        connection.close();
        return;
      }
      mediaClientRef.current = connection;
      const localTracks = localStreamRef.current?.getTracks()
        .filter((track) => track.readyState === "live") || [];
      await Promise.all(localTracks.map((track) => connection.produceTrack(track, {
        source: track.kind === "audio" ? "microphone" : "camera",
      })));
      syncRemoteState();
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

    const startSignaling = () => {
      if (active) socket.connect();
    };

    socket.on("connect", () => {
      socket.emit("meeting:join", {
        meetingId,
        displayName: displayNameRef.current,
      });
    });

    socket.on("meeting:error", ({ message }) => {
      setCleaningUp(true);
      closeMediaConnection();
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
    socket.on("meeting:peer-joined", (peer) => {
      if (peer?.name) {
        upsertRemoteParticipant({
          identity: peer.name,
          name: peer.name,
          displayName: peer.displayName,
        });
        syncRemoteState();
      }
    });
    socket.on("meeting:peer-left", (peer) => {
      if (peer?.name) closeRemoteParticipant(peer.name);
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
      media,
    }) => {
      if (joinedMeetingId && joinedMeetingId !== meetingId) {
        setError(t("The server joined a different meeting room. Please leave and rejoin."));
        capture.abort();
        closeMediaConnection();
        capture.detachAllRemotePeers();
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
      for (const peer of peers) {
        if (!peer?.name) continue;
        upsertRemoteParticipant({
          identity: peer.name,
          name: peer.name,
          displayName: peer.displayName,
        });
      }
      syncRemoteState();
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
      void connectMedia(media, socket).catch((mediaError) => setError(mediaError.message));
    });

    socket.on("meeting:chat", (message) => {
      setMessages((current) => [...current, message]);
    });

    socket.on("meeting:ended-by-host", ({ mediaId: sharedMediaId }) => {
      if (endingRef.current) return;
      endingRef.current = true;
      capture.abort();
      closeMediaConnection();
      capture.detachAllRemotePeers();
      peersRef.current.clear();
      setRemotePeers([]);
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
      closeMediaConnection();
      capture.detachAllRemotePeers();
      peersRef.current.clear();
      setRemotePeers([]);
      console.warn(`[meeting] socket disconnected: ${reason}`);
      const decision = reconnectPolicy.onDisconnect(reason);
      if (decision.action === "auto") {
        setReconnecting(true);
      } else if (decision.action === "reconnect") {
        setReconnecting(true);
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (active && !endingRef.current && !socket.connected) socket.connect();
        }, decision.delayMs);
      } else if (decision.action === "give-up") {
        setReconnecting(false);
        setError(t("Lost connection to the meeting server. Reload the page to rejoin."));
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
    return () => {
      active = false;
      clearTimeout(reconnectTimer);
      setReconnecting(false);
      setSocketReady(false);
      if (!endingRef.current) {
        capture.abort();
      }
      socket.disconnect();
      closeMediaConnection();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      capture.detachAllRemotePeers();
      peersRef.current.clear();
    };
  }, [
    capture.abort,
    capture.attachRemoteStream,
    capture.detachAllRemotePeers,
    capture.detachRemotePeer,
    capture.setSelfSpeaker,
    capture.startSession,
    capture.updatePeerSpeaker,
    closeMediaConnection,
    t,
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
      closeMediaConnection();
      capture.detachAllRemotePeers();
      peersRef.current.clear();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      navigate("/workspace?view=meetings", { replace: true });
      return;
    }

    const captured = await capture.finalize();

    closeMediaConnection();
    capture.detachAllRemotePeers();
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
          </div>
          <span>
            {1 + remotePeers.length} {t("/ 6 connected ·")} {isHostState ? i18nT("Host (saves & analyzes recording)") : i18nT("Participant")}
          </span>
        </div>
        <div className="meeting-header-actions">
          {audioPlaybackBlocked && remotePeers.some((peer) =>
            peer.stream?.getAudioTracks().some((track) => track.readyState === "live"),
          ) && (
            <button type="button" onClick={enableMeetingAudio}>
              {i18nT("Enable meeting audio")}
            </button>
          )}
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
            <div className={`video-tile${isSelfSpeaking ? " speaking" : ""}`}>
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
              </label>
            </div>
            {remotePeers.slice(0, 5).map((peer) => (
              <RemoteTile
                key={peer.socketId}
                peer={peer}
                remoteAudioElementsRef={remoteAudioElementsRef}
                onAudioPlaybackBlocked={onAudioPlaybackBlocked}
                onAudioPlaybackError={onAudioPlaybackError}
              />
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
      const {meeting_id, mode} = await response.json();
      if (meeting_id !== meetingId || !["MULTITRACK", "LEGACY"].includes(mode)) throw Error("Unknown capture mode.");
      setResolved({meetingId, mode});
    }).catch(error => { if (!controller.signal.aborted) setResolved({meetingId, error:error.message}); });
    return () => controller.abort();
  }, [meetingId,loggedIn,navigate]);
  if (resolved?.meetingId !== meetingId) return <p>Loading meeting…</p>;
  if (resolved.error) return <p role="alert">{resolved.error}</p>;
  return resolved.mode === "MULTITRACK" ? <MultiTrackRoom key={meetingId}/> : <MeetingRoom key={meetingId}/>;
}
