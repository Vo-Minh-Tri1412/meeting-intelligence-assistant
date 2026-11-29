import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Calendar, FileText, Bookmark, BookOpen, Captions, Check, ClipboardList, Copy, Hourglass, Loader2, Maximize2, MessageSquare, Mic, MicOff, PanelRight,
  PhoneOff, Settings, Sparkles, Stethoscope, Users, Video, VideoOff, X,
} from "lucide-react";
import { useAuth } from "../../conextAPI/authContext";
import { joinMeetApiCall, workspaceApiCall } from "../../../service/apiCalls";
import { useLiveProposals } from "../../../hooks/useLiveProposals.js";
import { useLiveMeetingInsights } from "../../../hooks/useLiveMeetingInsights.js";
import { useSpeaking } from "../../../hooks/useSpeaking.js";
import { formatClock } from "../../../lib/format";
import { usePreferences } from "../../../preferences/PreferencesProvider";
import { accentVars } from "../../../preferences/prefsModel.js";
import { useI18n } from "../../../i18n/I18nProvider";
import { uiLocale } from "../../../i18n/locale.js";
import MeetingLayout from "../layout/MeetingLayout.jsx";
import { callLayout, isPanelVisible, revealPanel, togglePanel } from "../layout/layoutActions.js";
import LivePanel, { SoundToggle } from "../live/LivePanel.jsx";
import MeetingRecap from "../live/MeetingRecap.jsx";
import RoomPresentation, { ReactionPicker, useRoomReactions } from "./RoomPresentation.jsx";
import { playChime } from "../live/liveSound.js";
import SettingsDialog from "../../settings/SettingsDialog.jsx";
import { CommsProvider, useComms } from "../../comms/CommsProvider";
import ChatThread from "../../comms/ChatThread";
import ProfileTilePlaceholder from "../ProfileTilePlaceholder";
import { useMultiTrackCall } from "./useMultiTrackCall.js";
import { activeSpeakersSummary, micPhase, nameFor, participantsView, sharedElapsedSec } from "./callModel.mjs";
import { RoomCalendar, RoomDocuments } from "./RoomResources.jsx";
import CallParticipants from "./CallParticipants.jsx";
import CallDiagnostics from "./CallDiagnostics.jsx";
import CallResults from "./CallResults.jsx";
import S02ShadowPanel, { S01Comparison } from "../S02ShadowPanel.jsx";
import "../MeetingRoom.css";
import "../live/LivePanel.css";
import "../../comms/comms.css";
import "./call.css";

const LAYOUT_BUTTONS = [
  { preset: "side", label: "Video left, panel right", Icon: PanelRight },
  { preset: "focus", label: "Video focus", Icon: Maximize2 },
];

function MeetingChatButton({ meetingId, open, onClick, t }) {
  const { conversations } = useComms();
  const unread = conversations.find((conversation) => conversation.id === `meeting:${meetingId}`)?.unread || 0;
  return (
    <button type="button" className={`ctrl-circle ${open ? "is-active" : ""}`} onClick={onClick}
      title={t("In-call chat")} aria-label={t("Toggle chat")}>
      <MessageSquare size={18} />
      {unread > 0 && <span className="call-unread-dot" aria-hidden="true" />}
    </button>
  );
}

function DismissibleMeetingNotice({ children, role = "status", onDismiss, t }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div className="meeting-room-error" role={role}>
      <span>{children}</span>
      <button type="button" onClick={() => { setDismissed(true); onDismiss?.(); }} aria-label={t("Dismiss error")}>
        <X size={14} />
      </button>
    </div>
  );
}

function Tile({ stream, audioStream, speakerKey, onSpeakingChange, title, muted, micOn, waiting, self = false, t, profile }) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const [hasVideo, setHasVideo] = useState(false);
  const [playBlocked, setPlayBlocked] = useState(false);
  const speaking = useSpeaking(audioStream || stream, Boolean(micOn && !muted));
  useEffect(() => {
    if (!speakerKey || !onSpeakingChange) return undefined;
    onSpeakingChange(speakerKey, speaking);
    return () => onSpeakingChange(speakerKey, false);
  }, [speakerKey, speaking, onSpeakingChange]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream || null;
    if (audioRef.current && !self) {
      audioRef.current.srcObject = stream || null;
    }
    const check = () => setHasVideo(Boolean(stream?.getVideoTracks().some((v) => v.readyState === "live" && !v.muted)));
    check();
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
  }, [stream, self]);
  useEffect(() => {
    if (self || muted || !stream?.getAudioTracks().length) return undefined;
    let current = true;
    audioRef.current?.play().then(() => {
      if (current) setPlayBlocked(false);
    }).catch((error) => {
      if (current && error.name === "NotAllowedError") setPlayBlocked(true);
    });
    return () => { current = false; };
  }, [stream, self, muted]);
  return (
    <div className={`video-tile ${speaking ? "is-speaking" : ""}`}>
      <video ref={videoRef} autoPlay muted playsInline className={hasVideo ? "" : "video-hidden"} />
      {!self && <audio ref={audioRef} autoPlay muted={muted} />}
      {!hasVideo && <ProfileTilePlaceholder email={speakerKey} name={title} profile={profile} />}
      <label>
        <span className={`call-tile-mic ${micOn ? "is-on" : ""}`}>
          {waiting ? <Hourglass size={12} /> : micOn ? <Mic size={12} /> : <MicOff size={12} />}
        </span>
        {title}{self ? ` ${t("(You)")}` : ""}
        {speaking && <span className="speaking-pill">{t("Talking")}</span>}
        {!self && !muted && playBlocked && (
          <button type="button" onClick={() => audioRef.current.play().then(() => setPlayBlocked(false)).catch(() => {})}>
            {t("Enable audio")}
          </button>
        )}
      </label>
    </div>
  );
}

export default function MultiTrackCall({ meetingId: requestedMeetingId, mediaTransport, openDiagnostics = false, onBrowseWorkspace, onCallExit }) {
  const { meetingId: routeMeetingId } = useParams();
  const meetingId = requestedMeetingId || routeMeetingId;
  const navigate = useNavigate();
  const { loggedIn } = useAuth();
  const { t } = useI18n();
  const { prefs, update: updatePrefs, meetingMode, reducedMotion } = usePreferences();
  const call = useMultiTrackCall(meetingId, mediaTransport);

  const [me, setMe] = useState(() => localStorage.getItem("username") || "");
  const [directory, setDirectory] = useState({});
  const [meeting, setMeeting] = useState(null);
  const [pre, setPre] = useState({ loading: true, status: null });
  const [brief, setBrief] = useState(null);
  const [consent, setConsent] = useState(false);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [joining, setJoining] = useState(false);
  const [sheet, setSheet] = useState(openDiagnostics ? "diag" : "");
  const [showS02, setShowS02] = useState(false);
  const [documentSelection, setDocumentSelection] = useState(null);
  const [calendarFocus, setCalendarFocus] = useState(null);
  const assistantAnchor = useRef(null);
  const reactions = useRoomReactions(call.socketRef, meetingId, call.joinVersion, prefs.notifications.assistantReactions);
  const [drawer, setDrawer] = useState(null);
  const [focusCardId, setFocusCardId] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [speakingKeys, setSpeakingKeys] = useState(() => new Set());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lobbyVideoRef = useRef(null);

  useEffect(() => {
    if (!loggedIn) return undefined;
    const controller = new AbortController();
    fetch(`${call.origin}/meeting/${meetingId}/brief`, { credentials: "include", signal: controller.signal })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => { if (!controller.signal.aborted) setBrief(data); }).catch(() => {});
    return () => controller.abort();
  }, [call.origin, call.joined, loggedIn, meetingId, sheet === "documents"]);

  const handleSpeakingChange = useCallback((key, isSpeaking) => {
    setSpeakingKeys((prev) => {
      const has = prev.has(key);
      if (has === isSpeaking) return prev;
      const next = new Set(prev);
      if (isSpeaking) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  // Who am I, the member directory and this meeting's name / host.
  useEffect(() => {
    if (!loggedIn) { navigate("/login", { replace: true }); return; }
    workspaceApiCall().then(({ data }) => {
      if (data?.user?.emailId) setMe(data.user.emailId);
      setDirectory(data?.memberDirectory || {});
      setMeeting((data?.meetings || []).find((m) => m.meetId === meetingId) || null);
    }).catch(() => {});
    // Already ended? Show the results instead of the lobby.
    fetch(`${call.origin}/pilot/${meetingId}/status`, { credentials: "include" })
      .then(async (res) => setPre({ loading: false, status: res.ok ? await res.json() : null }))
      .catch(() => setPre({ loading: false, status: null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, loggedIn]);

  useEffect(() => {
    if (lobbyVideoRef.current) lobbyVideoRef.current.srcObject = call.camStream || null;
  }, [call.camStream, call.joined]);

  // Live AI proposals (everyone sees them, only the host decides).
  const live = useLiveProposals(call.socketRef, meetingId, call.joined);
  const insights = useLiveMeetingInsights(call.socketRef, meetingId, call.joinVersion);
  const [seenAdviceVersion, setSeenAdviceVersion] = useState(0);
  const recapOpened = useRef(false);
  useEffect(() => {
    if (!insights.autoOpenRecap || recapOpened.current) return;
    recapOpened.current = true;
    const key = `meeting-recap-opened:${meetingId}:${me}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch { /* The ref still covers reconnects. */ }
    setSheet((current) => current || "recap");
  }, [insights.autoOpenRecap, meetingId, me]);
  const { notifications, unseen } = live.state;
  const chimed = useRef(new Set());
  useEffect(() => { if (call.joined) live.sync(); }, [call.joined, call.joinVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const fresh = notifications.filter((n) => !chimed.current.has(n.key));
    fresh.forEach((n) => chimed.current.add(n.key));
    if (fresh.length && prefs.notifications.sound) playChime();
  }, [notifications, prefs.notifications.sound]);

  const s02Primary = Boolean(call.status?.s02_primary_enabled);
  const defaultLayout = callLayout(prefs.meeting.layout);
  const layout = s02Primary
    ? { ...defaultLayout, preset: "side", show: { ...defaultLayout.show, script: showS02 } }
    : defaultLayout;
  const llmVisible = isPanelVisible(layout, "llm", drawer);
  const aiUnread = unseen.length + Number(Boolean(insights.advice && insights.adviceVersion > seenAdviceVersion && !llmVisible));
  useEffect(() => {
    if (llmVisible && insights.advice) setSeenAdviceVersion(insights.adviceVersion);
  }, [llmVisible, insights.advice, insights.adviceVersion]);
  useEffect(() => { if (llmVisible && unseen.length) live.markSeen?.(); }, [llmVisible, unseen.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const updateLayout = useCallback((patch) => {
    if (s02Primary && patch.show?.script != null) setShowS02(patch.show.script);
    updatePrefs({ meeting: { layout: patch } });
  }, [s02Primary, updatePrefs]);
  const onPanelButton = (name) => {
    const next = togglePanel(layout, name, drawer);
    if (next.patch) updateLayout(next.patch);
    setDrawer(next.drawer);
  };
  const showPanel = (name) => {
    const next = revealPanel(layout, name, drawer);
    if (next.patch) updateLayout(next.patch);
    if (next.drawer !== drawer) setDrawer(next.drawer);
  };
  const openResource = (name, doc = null) => {
    if (name === "documents") setDocumentSelection(doc);
    if (name === "calendar") setCalendarFocus(doc);
    setSheet(name);
  };
  const openSaved = (card) => {
    if (card.appliedKind === "event") {
      openResource("calendar", { id: card.appliedItemId, date: card.appliedStart || card.proposal.start });
    } else if (onBrowseWorkspace) {
      onBrowseWorkspace(meetingId, card.appliedItemId);
    } else {
      navigate("/workspace?" + new URLSearchParams({ view: "tasks", task: card.appliedItemId }));
    }
  };
  const viewCard = (cardId) => {
    setSheet("");
    showPanel("llm");
    setFocusCardId(cardId);
    window.setTimeout(() => setFocusCardId((c) => (c === cardId ? null : c)), 2500);
  };


  // Keep the results open while the meeting's media and connection are released.
  useEffect(() => {
    if (!call.ended || !call.joined) return;
    void call.leave();
    onCallExit?.();
  }, [call.ended, call.joined, onCallExit]); // eslint-disable-line react-hooks/exhaustive-deps

  const status = call.status;
  const phase = micPhase({ wanted: call.micWanted, turn: call.turn, capture: call.capturePhase });
  useEffect(() => {
    if (Number.isFinite(status?.server_time)) {
      setClockOffsetMs(status.server_time - Date.now());
    }
  }, [status?.server_time]);
  const isRecordingActive = Boolean(status?.audible_sessions?.length);
  const needsAgendaClock = Boolean(brief?.durationMinutes);
  useEffect(() => {
    if (!call.joined || (!isRecordingActive && !needsAgendaClock)) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [call.joined, isRecordingActive, needsAgendaClock]);
  const elapsedSec = sharedElapsedSec(status, nowMs, clockOffsetMs);
  const callElapsedSeconds = Math.max(0, (nowMs + clockOffsetMs - Date.parse(status?.created_at)) / 1000);
  const agendaRemaining = brief?.durationMinutes ? brief.durationMinutes * 60 - callElapsedSeconds : null;
  const agendaItems = brief?.agenda || [];
  const host = status?.owner || meeting?.owner?.emailId || "";
  const isHost = Boolean(status?.is_host);
  const people = useMemo(() => participantsView(status, call.peers, me, directory, host),
    [status, call.peers, me, directory, host]);
  const title = meeting?.name || t("Meeting");
  const audible = new Set(status?.voice_sessions || []);
  const recordingFailed = ["FAILED", "INCOMPLETE"].includes(call.capturePhase) || Boolean(status?.recording_failures?.length);
  const micOnEmails = new Set((status?.mic_on || []).map((e) => e.toLowerCase()));
  const activeSpeakerNames = useMemo(() => {
    const names = [];
    const meKey = String(me || "").toLowerCase();
    if (meKey && speakingKeys.has(meKey)) names.push(`${nameFor(me, directory)} ${t("(You)")}`);
    for (const p of call.peers) {
      const email = String(p.name || "").toLowerCase();
      if (email && speakingKeys.has(email)) names.push(nameFor(email, directory));
    }
    return names;
  }, [speakingKeys, me, directory, call.peers, t]);
  const activeSpeakerLabel = activeSpeakersSummary(activeSpeakerNames);

  const roomProps = {
    "data-mia-mode": meetingMode,
    style: accentVars(prefs.meeting.accent),
  };

  const doJoin = async (event) => {
    event?.preventDefault();
    setJoining(true);
    call.setError("");
    try {
      if (needsPassword) await joinMeetApiCall({ meetId: meetingId, password });
      await call.join();
    } catch (e) {
      const msg = e?.response?.data?.msg || e.message || "";
      if (/Join the meeting before connecting/i.test(msg)) setNeedsPassword(true);
      else call.setError(msg);
    } finally {
      setJoining(false);
    }
  };

  const leave = async () => { await call.leave(); onCallExit?.(); navigate("/workspace?view=meetings"); };
  const endForAll = async () => {
    setConfirmEnd(false);
    try { await call.endForAll(); } catch (e) { call.setError(e.message); }
  };
  const copyLink = async () => {
    await navigator.clipboard?.writeText(`${window.location.origin}/meet/${meetingId}`).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const saveHighlight = async () => {
    try { await call.bookmark(); setSheet("highlights"); }
    catch (error) { call.setError(error.message); }
  };

  // ---- Results / not available ----------------------------------------------------------------
  if (pre.loading) return <div className="meeting-room meeting-lobby-screen" {...roomProps}><Loader2 className="call-spin" /></div>;
  if (call.ended || (!call.joined && pre.status && pre.status.phase !== "OPEN")) {
    return (
      <div className="meeting-room meeting-lobby-screen" {...roomProps}>
        <CallResults meetingId={meetingId} title={title} />
      </div>
    );
  }
  if (!call.rtcEnabled) {
    return (
      <div className="meeting-room meeting-lobby-screen" {...roomProps}>
        <div className="meeting-lobby-card"><p>{t("Multi-track meetings are disabled on this server.")}</p></div>
      </div>
    );
  }

  // ---- Lobby ------------------------------------------------------------------------------------
  if (!call.joined) {
    return (
      <div className="meeting-room meeting-lobby-screen multitrack-lobby" {...roomProps}>
        <form className="meeting-lobby-card" onSubmit={doJoin}>
          <h2>{title}</h2>
          {brief && (brief.documentProjectId || brief.purpose || brief.tasks.length > 0 || brief.events?.length > 0 || brief.history.length > 0 || agendaItems.length > 0) && (
            <details>
              <summary>{t("Before you join")}</summary>
              {brief.documentProjectId && <p className="lobby-context-note" role="status">
                {t("Project documents · {count}", { count: brief.documents?.length || 0 })}
              </p>}
              {brief.purpose && <p>{brief.purpose}</p>}
              {agendaItems.length > 0 && <><strong>{t("Agenda")}</strong>
                <ol>{agendaItems.map(({ id, title }) => <li key={id}>{title}</li>)}</ol></>}
              {brief.participants.length > 0 && <section>
                <strong>{t("Participants")}</strong>
                <ul>{brief.participants.map((member, index) => (
                  <li key={index}>{typeof member === "string" ? member : [member.name, member.role].filter(Boolean).join(" · ")}</li>
                ))}</ul>
              </section>}
              {brief.tasks.length > 0 && <>
                <strong>{t("Open tasks")}</strong>
                <ul>{brief.tasks.map(({ title, deadline }, index) => (
                  <li key={index}>{title}{deadline && ` · ${new Date(deadline).toLocaleDateString(uiLocale())}`}</li>
                ))}</ul>
              </>}
              {brief.events?.length > 0 && <>
                <strong>{t("Upcoming events")}</strong>
                <ul>{brief.events.map(({ title, start }, index) => (
                  <li key={index}>{title}{start && ` · ${new Date(start).toLocaleString(uiLocale())}`}</li>
                ))}</ul>
              </>}
              {brief.history.map(({ title, summary, partial }, index) => (
                <section key={index}>
                  <strong>{title || t("Meeting summary")}</strong>
                  {partial && <p>{t("This summary may be incomplete.")}</p>}
                  <p>{summary}</p>
                </section>
              ))}
            </details>
          )}
          {call.error && (
            <DismissibleMeetingNotice key={call.error} role="alert" onDismiss={() => call.setError("")} t={t}>
              {t(call.error)}
            </DismissibleMeetingNotice>
          )}
          <div className="lobby-preview">
            <video ref={lobbyVideoRef} autoPlay muted playsInline className={call.camOn ? "" : "video-hidden"} />
            {!call.camOn && (
              <ProfileTilePlaceholder email={String(me || "").toLowerCase()} name={nameFor(me, directory)}
                profile={directory[String(me || "").toLowerCase()]} />
            )}
          </div>
          <div className="lobby-toggles">
            <button type="button" className={`lobby-toggle-btn ${call.micWanted ? "active" : ""}`} onClick={call.toggleMic}>
              {call.micWanted ? <Mic size={16} /> : <MicOff size={16} />} {call.micWanted ? t("Mic: ON") : t("Mic: OFF")}
            </button>
            <button type="button" className={`lobby-toggle-btn ${call.camOn ? "active" : ""}`} onClick={call.toggleCam}>
              {call.camOn ? <Video size={16} /> : <VideoOff size={16} />} {call.camOn ? t("Camera: ON") : t("Camera: OFF")}
            </button>
          </div>
          {needsPassword && (
            <label className="lobby-field">
              {t("Meeting password")}
              <input type="password" required minLength={6} maxLength={6} value={password}
                onChange={(e) => setPassword(e.target.value)} placeholder={t("Password")} />
            </label>
          )}
          <label className="call-consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t("While my microphone is on, my voice is recorded so the AI can summarize the meeting and suggest tasks.")}</span>
          </label>
          <div className="lobby-actions">
            <button type="button" className="lobby-back-btn" onClick={() => { void call.leave(); navigate("/workspace?view=meetings"); }}>
              {t("Back")}
            </button>
            <button type="submit" className="lobby-join-btn" disabled={!consent || joining || !call.connected}>
              {joining ? t("Joining…") : t("Join meeting room")}
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ---- In the call ------------------------------------------------------------------------------
  const tileCount = Math.min(6, 1 + call.peers.length);
  const panels = {
    ...(s02Primary && {
      script: {
        title: "Transcript S02 · 10 giây",
        icon: <Captions size={15} />,
        content: <S02ShadowPanel key={meetingId} origin={call.origin} meetingId={meetingId} primary />,
      },
    }),
    llm: {
      title: t("LLM assistant"),
      icon: <Sparkles size={15} />,
      badge: aiUnread ? <span className="live-badge">{aiUnread}</span> : null,
      actions: <SoundToggle soundOn={prefs.notifications.sound} onToggle={() => updatePrefs({ notifications: { sound: !prefs.notifications.sound } })} />,
      content: <LivePanel live={live} meetingId={meetingId} focusCardId={focusCardId} microphoneStartsAsr
        asrRunning={(status?.mic_on || []).length > 0} insightsEnabled={insights.enabled} advice={insights.advice}
        onOpenResource={openResource} onOpenSaved={openSaved} />,
    },
  };

  const micButton = {
    off: { Icon: MicOff, cls: "off", label: t("Turn on microphone") },
    waiting: { Icon: Hourglass, cls: "is-waiting", label: t("Waiting for a free microphone") },
    starting: { Icon: Loader2, cls: "is-waiting", label: t("Starting microphone…") },
    stopping: { Icon: Loader2, cls: "is-waiting", label: t("Saving your audio…") },
    live: { Icon: Mic, cls: "", label: t("Mute microphone") },
  }[phase];

  const sheets = {
    calendar: { title: t("Project calendar"), body:
      <RoomCalendar origin={call.origin} meetingId={meetingId} cards={live.state.cards} focus={calendarFocus} onReview={viewCard}/> },
    documents: { title: t("Project documents"), body: brief?.documentProjectId
      ? <RoomDocuments key={brief.documentProjectId} projectId={brief.documentProjectId} documents={brief.documents || []}
          selected={documentSelection} onSelect={setDocumentSelection} />
      : <p className="call-empty">{t(brief?.hasLinkedProject ? "Only project members can access these documents."
        : "No shared project is available in this room.")}</p> },
    recap: { title: t("Meeting summary"), body: <MeetingRecap recap={insights.recap} /> },
    highlights: {
      title: t("Meeting highlights"),
      body: <div className="meeting-insight">
        <button type="button" onClick={saveHighlight} className="live-btn live-btn--primary">{t("Bookmark this moment")}</button>
        <p>{t("Say “Ghim đoạn này” to bookmark by voice.")}</p>
        <ul>{(status?.highlights || []).map((item) => (
          <li key={item.id}>{formatClock(Math.floor(item.timeMs / 1000))} · {nameFor(item.author, directory)}</li>
        ))}</ul>
      </div>,
    },
    agenda: {
      title: t("Agenda"),
      body: <div className="meeting-insight">
        <ul>{agendaItems.map(({ id, title }) => {
          const evidence = insights.recap?.agendaProgress?.find((entry) => entry.itemId === id);
          return <li key={id}>{title} {evidence && <span className="live-tag"><Check size={14} /> {t("Discussed")}</span>}</li>;
        })}</ul>
      </div>,
    },
    chat: { title: t("In-call chat"), body: <ChatThread conversationId={`meeting:${meetingId}`} profiles={directory} /> },
    people: {
      title: t("Participants ({count})", { count: people.filter((p) => p.connected).length }),
      body: (
        <CallParticipants people={people} status={status} canModerate={Boolean(status?.operator)} isHost={isHost}
          speakingEmails={speakingKeys} onRevoke={call.revokeMic} onModerator={call.setModerator} />
      ),
    },
    diag: {
      title: t("Diagnostics"),
      body: <>
        <CallDiagnostics status={status} origin={call.origin} meetingId={meetingId} />
        {s02Primary && !status?.s02_only && <S01Comparison key={meetingId} origin={call.origin} meetingId={meetingId} />}
        {!s02Primary && isHost && status?.s02_shadow_enabled && (
          <S02ShadowPanel key={meetingId} origin={call.origin} meetingId={meetingId} />
        )}
      </>,
    },
  };

  return (
    <CommsProvider me={me}>
      <div className="meeting-room multitrack-call" {...roomProps}>
        <header className="meeting-room-header">
          <div>
            <div className="call-title">
              <strong>{title}</strong>
              {isRecordingActive && (
                <span className="rec-badge" title={t("Multi-track audio recording active")}>
                  <i className="rec-dot" /> {t("REC")} {formatClock(elapsedSec)}
                </span>
              )}
              {activeSpeakerLabel && (
                <span className="talking-badge" role="status" aria-live="polite">
                  <Mic size={12} /> {t("Talking: {names}", { names: activeSpeakerLabel })}
                </span>
              )}
            </div>
            <span>
              {t("{count} in the call", { count: 1 + call.peers.length })}
              {" · "}
              {t("{used} / {capacity} microphones open", { used: (status?.mic_on || []).length, capacity: status?.mic_capacity || 0 })}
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
            <button type="button" onClick={copyLink} title={t("Copy HTTPS room link")}>
              {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? t("Copied link") : t("Copy link")}
            </button>
            {onBrowseWorkspace && (
              <button type="button" onClick={() => onBrowseWorkspace(meetingId)} title={t("Browse workspace")}>
                {t("Workspace")}
              </button>
            )}
          </div>
        </header>

        <div className="room-tools-band">
        <nav className="room-tools" aria-label={t("Meeting tools")}>
          <button ref={assistantAnchor} className="room-assistant-launch" aria-pressed={llmVisible} onClick={() => { setSheet(""); onPanelButton("llm"); }}>
            <Sparkles size={15}/>{t("Assistant")}{aiUnread > 0 && <b>{aiUnread}</b>}</button>
          {[
            ["calendar", "Project calendar", Calendar], ["documents", "Project documents", FileText],
            ...(insights.enabled ? [["recap", "Meeting summary", BookOpen]] : []),
            ["highlights", "Meeting highlights", Bookmark],
          ].map(([key, label, Icon]) => <button key={key} aria-pressed={sheet === key}
            onClick={() => {
              if (sheet === key) setSheet("");
              else openResource(key);
            }}>
            <Icon size={15}/>{t(label)}</button>)}
          {s02Primary && <button aria-pressed={showS02} onClick={() => { setSheet(""); onPanelButton("script"); }}>
            <Captions size={15}/>{t("Transcript")}</button>}
          {agendaItems.length > 0 && <button aria-pressed={sheet === "agenda"} onClick={() => setSheet(sheet === "agenda" ? "" : "agenda")}>
            <ClipboardList size={15}/>{t("Agenda")}</button>}
          {status?.operator && <button className="room-diagnostics" aria-label={t("Diagnostics")} title={t("Diagnostics")}
            onClick={() => setSheet(sheet === "diag" ? "" : "diag")}><Stethoscope size={15}/></button>}
        </nav>
        </div>
        {!call.connected && (
          <DismissibleMeetingNotice t={t}>{t("Connection to the meeting was interrupted. Reconnecting…")}</DismissibleMeetingNotice>
        )}
        {recordingFailed && (
          <DismissibleMeetingNotice t={t}>
            {t("Part of this call could not be recorded. The AI summary may be incomplete.")}
          </DismissibleMeetingNotice>
        )}
        {Number.isFinite(agendaRemaining) && agendaRemaining <= 300 && (
          <DismissibleMeetingNotice t={t}>
            {agendaRemaining <= 0 ? t("The meeting has reached its planned end time.")
              : t("{minutes} minutes left in the agenda", { minutes: Math.ceil(agendaRemaining / 60) })}
          </DismissibleMeetingNotice>
        )}
        {(call.error || call.notice) && (
          <DismissibleMeetingNotice key={call.error || call.notice} role="alert"
            onDismiss={() => { call.setError(""); call.setNotice(""); }} t={t}>
            {t(call.error || call.notice)}
          </DismissibleMeetingNotice>
        )}

        <MeetingLayout
          layout={layout}
          drawer={drawer}
          onLayoutChange={updateLayout}
          onDrawerChange={setDrawer}
          panels={panels}
          stage={(
            <main className={`video-grid tiles-${tileCount}`}>
              <Tile self stream={call.camStream} audioStream={call.micStream} speakerKey={String(me || "").toLowerCase()}
                onSpeakingChange={handleSpeakingChange} title={nameFor(me, directory)}
                profile={directory[String(me || "").toLowerCase()]}
                micOn={phase === "live"} waiting={phase === "waiting"} t={t} />
              {call.peers.slice(0, 5).map((peer) => {
                const email = String(peer.name || "").toLowerCase();
                return (
                  <Tile key={peer.id} stream={peer.stream} speakerKey={email} onSpeakingChange={handleSpeakingChange}
                    title={nameFor(email, directory)} t={t} profile={directory[email]}
                    muted={!audible.has(peer.id)} micOn={micOnEmails.has(email)}
                    waiting={(status?.waiting || []).includes(email)} />
                );
              })}
            </main>
          )}
        />
        <RoomPresentation presentation={prefs.notifications.toasts ? live.state.presentation : null}
          cards={live.state.cards} reactions={reactions} anchor={assistantAnchor} reducedMotion={reducedMotion}
          onView={viewCard} onSaved={openSaved} nameFor={(email) => nameFor(email, directory)} />
        <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} initialTab="meeting" />

        {sheet && (sheet !== "diag" || status?.operator) && (
          <aside className="meeting-chat call-sheet" aria-label={sheets[sheet].title}>
            <div className="meeting-chat-header">
              <strong>{sheets[sheet].title}</strong>
              <button type="button" onClick={() => setSheet("")} aria-label={t("Close")}><X size={16} /></button>
            </div>
            <div className="call-sheet-body">{sheets[sheet].body}</div>
          </aside>
        )}

        {confirmEnd && (
          <div className="call-confirm" role="dialog">
            <p>{t("End the meeting for everyone? Recordings are saved and processed afterwards.")}</p>
            <div>
              <button type="button" className="lobby-back-btn" onClick={() => setConfirmEnd(false)}>{t("Cancel")}</button>
              <button type="button" className="leave-pill" onClick={endForAll}>{t("End for everyone")}</button>
            </div>
          </div>
        )}

        <footer className="meeting-controls room-call-controls">
          <button type="button" className={`ctrl-circle ${micButton.cls}`} onClick={call.toggleMic}
            disabled={phase === "stopping"} aria-label={t("Toggle microphone")} title={micButton.label}>
            <micButton.Icon size={18} className={["starting", "stopping"].includes(phase) ? "call-spin" : ""} />
          </button>
          <button type="button" className={`ctrl-circle ${call.camOn ? "" : "off"}`} onClick={call.toggleCam}
            aria-label={t("Toggle camera")} title={call.camOn ? t("Turn off camera") : t("Turn on camera")}>
            {call.camOn ? <Video size={18} /> : <VideoOff size={18} />}
          </button>
          <MeetingChatButton meetingId={meetingId} open={sheet === "chat"}
            onClick={() => setSheet(sheet === "chat" ? "" : "chat")} t={t} />
          <div className="call-people-controls">
            <button type="button" className={`ctrl-circle ${sheet === "people" ? "is-active" : ""}`} onClick={() => setSheet(sheet === "people" ? "" : "people")}
              title={t("Participants")} aria-label={t("Participants")}>
              <Users size={18} />
              {(status?.waiting || []).length > 0 && status?.operator && <span className="live-badge">{status.waiting.length}</span>}
            </button>
            <ReactionPicker socketRef={call.socketRef} meetingId={meetingId} />
          </div>
          <button type="button" className="leave-pill" onClick={leave} title={t("Leave meeting")}>
            <PhoneOff size={16} /> {t("Leave call")}
          </button>
          {isHost && (
            <button type="button" className="leave-pill call-end-all" onClick={() => setConfirmEnd(true)}>
              {t("End for everyone")}
            </button>
          )}
        </footer>
      </div>
    </CommsProvider>
  );
}
