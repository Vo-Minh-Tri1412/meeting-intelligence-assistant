import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FiActivity, FiCalendar, FiCheckCircle, FiChevronRight, FiClock, FiCpu,
  FiFileText, FiFilm, FiGrid, FiList, FiLogOut, FiPlus, FiRefreshCw,
  FiSearch, FiUploadCloud, FiUsers, FiX,
} from "react-icons/fi";
import { useNavigate, useSearchParams } from "react-router-dom";
import { createMeetApiCall, joinMeetApiCall, logoutApiCall, workspaceApiCall } from "../../service/apiCalls";
import { listMedia, retryMedia, mediaError } from "../../service/mediaApi";
import {
  actionsError, applyProposal, getActionsState, localInputToIsoWithOffset,
  updateEventItem, updateTaskItem,
} from "../../service/actionsApi";
import { formatClock, formatFileSize } from "../../lib/format";
import StatusBadge, { PROCESSING_STATUSES } from "../common/StatusBadge";
import { useAuth } from "../conextAPI/authContext";
import "./Workspace.css";
import UploadModal from "../modals/UploadModal";
import TranscriptLabPanel from "./TranscriptLabPanel";

const formatDate = (value) => {
  if (!value) return "No date set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Invalid date" : date.toLocaleString("en-US");
};

const initials = (email = "") => (email || "U").slice(0, 2).toUpperCase();

const VIEW_MAP = {
  tasks: "Tasks & deadlines",
  schedule: "Schedule",
  lab: "Transcript lab",
  uploads: "Uploaded media",
  meetings: "Meetings",
};

const VIEW_TO_PARAM = {
  "Tasks & deadlines": "tasks",
  Schedule: "schedule",
  "Transcript lab": "lab",
  "Uploaded media": "uploads",
  Meetings: "meetings",
};

function Workspace() {
  const { loggedIn, logoutHandle } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = VIEW_MAP[searchParams.get("view")] || "Tasks & deadlines";
  const [activeView, setActiveView] = useState(initialView);
  const [workspace, setWorkspace] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [events, setEvents] = useState([]);
  const [transcriptRuns, setTranscriptRuns] = useState([]);
  const [query, setQuery] = useState("");
  const [showNewMeeting, setShowNewMeeting] = useState(false);
  const [showJoinMeeting, setShowJoinMeeting] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [showNewEvent, setShowNewEvent] = useState(false);
  const [meetingName, setMeetingName] = useState("");
  const [password, setPassword] = useState("");
  const [meetingId, setMeetingId] = useState("");

  // Quick manual task / event creation state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskOwner, setTaskOwner] = useState("");
  const [taskDeadlineLocal, setTaskDeadlineLocal] = useState("");
  const [eventTitle, setEventTitle] = useState("");
  const [eventStartLocal, setEventStartLocal] = useState("");
  const [eventEndLocal, setEventEndLocal] = useState("");
  const [eventParticipants, setEventParticipants] = useState("");
  const [eventLocation, setEventLocation] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [isList, setIsList] = useState(false);

  const notify = (msg) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 2800);
  };

  useEffect(() => {
    const requested = VIEW_MAP[searchParams.get("view")];
    if (requested && requested !== activeView) {
      setActiveView(requested);
    }
  }, [searchParams, activeView]);

  const selectView = (label) => {
    setActiveView(label);
    const param = VIEW_TO_PARAM[label];
    setSearchParams(param ? { view: param } : {}, { replace: true });
  };

  const handleSignOut = async () => {
    try {
      await logoutApiCall();
    } catch {
      /* Clear local state even if server session already expired. */
    }
    logoutHandle();
    navigate("/login", { replace: true });
  };

  const loadActions = useCallback(async () => {
    try {
      const state = await getActionsState();
      setTasks(state.tasks || []);
      setEvents(state.events || []);
      setTranscriptRuns(state.transcriptRuns || []);
    } catch (requestError) {
      if (requestError.response?.status === 403) {
        logoutHandle();
        navigate("/login", { replace: true });
      }
    }
  }, [logoutHandle, navigate]);

  const loadUploads = useCallback(async (silent = false) => {
    try {
      const items = await listMedia();
      setUploads(items);
    } catch (requestError) {
      if (requestError.response?.status === 403) {
        logoutHandle();
        navigate("/login", { replace: true });
      } else if (!silent) {
        setError(mediaError(requestError));
      }
    }
  }, [logoutHandle, navigate]);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [response, mediaItems, actionState] = await Promise.all([
        workspaceApiCall(),
        listMedia().catch(() => []),
        getActionsState().catch(() => ({ tasks: [], events: [], transcriptRuns: [] })),
      ]);
      setWorkspace(response.data);
      setUploads(mediaItems);
      setTasks(actionState.tasks || []);
      setEvents(actionState.events || []);
      setTranscriptRuns(actionState.transcriptRuns || []);
    } catch (requestError) {
      if (requestError.response?.status === 403) {
        logoutHandle();
        navigate("/login", { replace: true });
      } else {
        setError(requestError.response?.data?.msg || "Unable to load workspace data.");
      }
    } finally {
      setLoading(false);
    }
  }, [logoutHandle, navigate]);

  useEffect(() => {
    if (!loggedIn) {
      navigate("/login");
      return;
    }
    loadWorkspace();
  }, [loggedIn, loadWorkspace, navigate]);

  const hasBusyUploads = uploads.some((item) => PROCESSING_STATUSES.includes(item.status));
  useEffect(() => {
    if (!loggedIn || !hasBusyUploads) return undefined;
    const timer = window.setInterval(() => loadUploads(true), 3000);
    return () => window.clearInterval(timer);
  }, [loggedIn, hasBusyUploads, loadUploads]);

  const meetings = workspace?.meetings || [];
  const openTasksCount = tasks.filter((t) => t.status === "open").length;
  const scheduledEventsCount = events.filter((e) => e.status === "scheduled").length;

  const filteredMeetings = useMemo(() => meetings.filter((meeting) =>
    `${meeting.name || ""} ${meeting.meetId || ""} ${meeting.owner?.emailId || ""}`
      .toLowerCase().includes(query.toLowerCase()),
  ), [meetings, query]);

  const filteredUploads = useMemo(() => uploads
    .filter((item) => `${item.title || ""} ${item.kind || ""} ${item.status || ""}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt)),
  [uploads, query]);

  const filteredTasks = useMemo(() => tasks
    .filter((t) => `${t.title || ""} ${t.owner || ""} ${t.status || ""} ${t.description || ""}`.toLowerCase().includes(query.toLowerCase())),
  [tasks, query]);

  const filteredEvents = useMemo(() => events
    .filter((e) => `${e.title || ""} ${e.location || ""} ${(e.participants || []).join(" ")} ${e.status || ""}`.toLowerCase().includes(query.toLowerCase())),
  [events, query]);

  const handleRetryUpload = async (mediaItem) => {
    setError("");
    try {
      await retryMedia(mediaItem.id);
      await loadUploads(true);
      notify("Re-queued media processing.");
    } catch (requestError) {
      setError(mediaError(requestError));
    }
  };

  const handleToggleTaskStatus = async (task, nextStatus) => {
    setError("");
    try {
      await updateTaskItem(task.id, { status: nextStatus });
      await loadActions();
      notify(`Task marked as ${nextStatus}.`);
    } catch (err) {
      setError(actionsError(err));
    }
  };

  const handleToggleEventStatus = async (ev, nextStatus) => {
    setError("");
    try {
      await updateEventItem(ev.id, { status: nextStatus });
      await loadActions();
      notify(`Event ${nextStatus === "cancelled" ? "cancelled" : "restored"}.`);
    } catch (err) {
      setError(actionsError(err));
    }
  };

  const handleCreateManualTask = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await applyProposal({
        proposalId: `manual-task-${Date.now()}`,
        operation: "create_task",
        title: taskTitle.trim(),
        owner: taskOwner.trim() || null,
        deadline: localInputToIsoWithOffset(taskDeadlineLocal),
      });
      setTaskTitle("");
      setTaskOwner("");
      setTaskDeadlineLocal("");
      setShowNewTask(false);
      await loadActions();
      notify("Task added to workspace.");
    } catch (err) {
      setError(actionsError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateManualEvent = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await applyProposal({
        proposalId: `manual-event-${Date.now()}`,
        operation: "create_event",
        title: eventTitle.trim(),
        start: localInputToIsoWithOffset(eventStartLocal),
        end: localInputToIsoWithOffset(eventEndLocal),
        participants: eventParticipants.split(",").map((s) => s.trim()).filter(Boolean),
        location: eventLocation.trim() || null,
        allowOverlap: true,
      });
      setEventTitle("");
      setEventStartLocal("");
      setEventEndLocal("");
      setEventParticipants("");
      setEventLocation("");
      setShowNewEvent(false);
      await loadActions();
      notify("Event added to schedule.");
    } catch (err) {
      setError(actionsError(err));
    } finally {
      setSaving(false);
    }
  };

  const createMeeting = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await createMeetApiCall({ name: meetingName.trim(), password });
      setMeetingName("");
      setPassword("");
      setShowNewMeeting(false);
      notify("Meeting created successfully.");
      await loadWorkspace();
    } catch (requestError) {
      setError(requestError.response?.data?.msg || "Unable to create meeting.");
    } finally {
      setSaving(false);
    }
  };

  const joinMeeting = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await joinMeetApiCall({ meetId: meetingId.trim(), password });
      setMeetingId("");
      setPassword("");
      setShowJoinMeeting(false);
      await loadWorkspace();
      navigate(`/meet/${meetingId.trim()}`);
    } catch (requestError) {
      setError(requestError.response?.data?.msg || "Unable to join meeting.");
    } finally {
      setSaving(false);
    }
  };

  const meetingMembers = workspace?.currentMeeting
    ? (Array.isArray(workspace.currentMeeting.participants) && workspace.currentMeeting.participants.length
      ? workspace.currentMeeting.participants
      : [workspace.currentMeeting.owner?.emailId, workspace.currentMeeting.user?.emailId]
    ).filter(Boolean)
    : [];

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand">
          <div className="brand-mark"><FiActivity /></div>
          <div><strong>Connect</strong><span>Meeting Intelligence</span></div>
        </div>
        <div className="workspace-project">
          <span className="eyebrow">SIGNED IN AS</span>
          <div className="project-picker">{workspace?.user?.emailId || "Loading account"}</div>
        </div>
        <nav className="workspace-nav" aria-label="Workspace views">
          <button onClick={() => setShowUpload(true)}>
            <FiUploadCloud /><span>Upload video / audio</span>
          </button>
          {[
            ["Tasks & deadlines", FiCheckCircle, openTasksCount],
            ["Schedule", FiCalendar, scheduledEventsCount],
            ["Transcript lab", FiCpu, transcriptRuns.length],
            ["Uploaded media", FiFilm, uploads.length],
            ["Meetings", FiFileText, meetings.length],
          ].map(([label, Icon, count]) => (
            <button
              className={activeView === label ? "active" : ""}
              key={label}
              onClick={() => selectView(label)}
            >
              <Icon />
              <span>{label}</span>
              {count ? <b>{count}</b> : null}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="team-label"><FiUsers /> Current meeting members</div>
          {meetingMembers.length ? meetingMembers.map((email) => (
            <div className="mini-person" key={email}>
              <span className="avatar avatar-violet">{initials(email)}</span>
              <span>{email}</span>
              <i />
            </div>
          )) : <p className="sidebar-empty">No active meeting</p>}
          <button className="invite-button" onClick={() => setShowNewMeeting(true)}><FiPlus /> New meeting</button>
          <button className="invite-button" onClick={() => setShowJoinMeeting(true)}><FiChevronRight /> Join meeting</button>
          <button className="invite-button" onClick={handleSignOut}><FiLogOut /> Sign out</button>
        </div>
      </aside>

      <UploadModal open={showUpload} onClose={() => { setShowUpload(false); loadUploads(true); }} />

      <main className="workspace-main">
        <header className="workspace-header">
          <div>
            <p className="breadcrumb">Account <FiChevronRight /> Workspace</p>
            <h1>{activeView}</h1>
            <p className="header-subtitle">
              {activeView === "Tasks & deadlines" && "Approved action items and deadlines extracted from your meetings or created in your workspace."}
              {activeView === "Schedule" && "Approved calendar events with start/end validation and overlap protection."}
              {activeView === "Transcript lab" && "Test Gemini reasoning and 6-operation action proposals directly on clean benchmark transcripts."}
              {activeView === "Uploaded media" && "Real uploaded recordings processed by FFmpeg, ASR, and Gemini."}
              {activeView === "Meetings" && "Create or join up to 6-participant WebRTC rooms with automatic post-meeting AI synthesis."}
            </p>
          </div>
          <div className="header-actions">
            <button className="icon-button" aria-label="Refresh workspace" title="Refresh" onClick={loadWorkspace}>
              <FiRefreshCw />
            </button>
            <button className="new-meeting-button" onClick={() => selectView("Transcript lab")}>
              <FiCpu /> Transcript lab
            </button>
            <button className="new-meeting-button" onClick={() => setShowUpload(true)}>
              <FiUploadCloud /> Upload media
            </button>
            <button className="new-meeting-button" onClick={() => setShowNewMeeting(true)}>
              <FiPlus /> New meeting
            </button>
            <span className="avatar avatar-indigo" title={workspace?.user?.emailId || ""}>
              {initials(workspace?.user?.emailId)}
            </span>
          </div>
        </header>

        {error && <div className="workspace-error" role="alert">{error}</div>}

        {loading ? (
          <section className="empty-state-panel">
            <div className="empty-icon"><FiRefreshCw /></div>
            <h2>Loading workspace</h2>
            <p>Fetching your tasks, schedule, uploads, and meetings from MongoDB.</p>
          </section>
        ) : activeView === "Transcript lab" ? (
          <TranscriptLabPanel
            tasks={tasks}
            events={events}
            runs={transcriptRuns}
            onStateChanged={loadActions}
          />
        ) : activeView === "Tasks & deadlines" ? (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${openTasksCount ? "" : "offline"}`} />
                <div>
                  <strong>{openTasksCount ? `${openTasksCount} open tasks in progress` : "All tasks clear"}</strong>
                  <span>Approve Gemini proposals from Uploaded Media or Transcript Lab, or add a task directly</span>
                </div>
              </div>
              <div className="status-metric"><span>OPEN</span><strong>{openTasksCount}</strong></div>
              <div className="status-metric">
                <span>COMPLETED</span>
                <strong>{tasks.filter((t) => t.status === "completed").length}</strong>
              </div>
              <button className="open-meeting" onClick={() => setShowNewTask(true)}><FiPlus /> Add task</button>
            </section>

            <div className="content-toolbar">
              <div>
                <h2>Project tasks & deadlines</h2>
                <span className="section-count">{filteredTasks.length} records</span>
              </div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tasks or owners" />
                </label>
                <button className="approve-button" onClick={() => setShowNewTask(true)}>
                  <FiPlus /> New task
                </button>
              </div>
            </div>

            <div className="proposal-grid">
              {filteredTasks.map((task) => (
                <article className={`proposal-card ${task.status === "completed" ? "approved" : ""}`} key={task.id}>
                  <div className="proposal-topline">
                    <span className={`type-pill ${task.status === "completed" ? "blue" : task.status === "cancelled" ? "orange" : "purple"}`}>
                      {(task.status || "open").toUpperCase()}
                    </span>
                    <span className="proposal-id">v{task.version || 1}</span>
                  </div>
                  <h3>{task.title}</h3>
                  <p className="proposal-detail">
                    {task.description || "Approved workspace deliverable."}
                  </p>
                  <div className="evidence">
                    <FiClock />
                    <div>
                      <q>Deadline: {task.deadline ? formatDate(task.deadline) : "No deadline specified"}</q>
                      <small>Assignee: {task.owner || "Unassigned"}</small>
                    </div>
                  </div>
                  <div className="proposal-meta">
                    <span>{task.sourceMediaId ? "Source: Media upload" : task.sourceRunId ? "Source: Transcript lab" : "Source: Manual"}</span>
                    <span>Updated {formatDate(task.updatedAt)}</span>
                  </div>
                  <div className="card-actions">
                    {task.sourceMediaId && (
                      <button className="cancel-button" onClick={() => navigate(`/media/${task.sourceMediaId}?tab=analysis`)}>
                        Open recording
                      </button>
                    )}
                    {task.status !== "cancelled" && (
                      <button className="cancel-button" onClick={() => handleToggleTaskStatus(task, "cancelled")}>
                        Cancel
                      </button>
                    )}
                    {task.status !== "completed" ? (
                      <button className="approve-button" onClick={() => handleToggleTaskStatus(task, "completed")}>
                        Mark done
                      </button>
                    ) : (
                      <button className="approve-button" onClick={() => handleToggleTaskStatus(task, "open")}>
                        Reopen
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>

            {!filteredTasks.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiCheckCircle /></div>
                <h2>No tasks or deadlines yet</h2>
                <p>Run Gemini analysis on an uploaded recording or in the Transcript Lab, then click Approve & save to populate your project board.</p>
                <div style={{ display: "inline-flex", gap: 10 }}>
                  <button className="new-meeting-button" onClick={() => selectView("Transcript lab")}>
                    <FiCpu /> Try Transcript Lab
                  </button>
                  <button className="new-meeting-button" onClick={() => setShowNewTask(true)}>
                    <FiPlus /> Create task manually
                  </button>
                </div>
              </section>
            )}
          </>
        ) : activeView === "Schedule" ? (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${scheduledEventsCount ? "" : "offline"}`} />
                <div>
                  <strong>{scheduledEventsCount ? `${scheduledEventsCount} upcoming scheduled events` : "No scheduled events"}</strong>
                  <span>Validated calendar intervals approved from Gemini proposals or added directly</span>
                </div>
              </div>
              <div className="status-metric"><span>SCHEDULED</span><strong>{scheduledEventsCount}</strong></div>
              <div className="status-metric">
                <span>CANCELLED</span>
                <strong>{events.filter((e) => e.status === "cancelled").length}</strong>
              </div>
              <button className="open-meeting" onClick={() => setShowNewEvent(true)}><FiPlus /> Schedule event</button>
            </section>

            <div className="content-toolbar">
              <div>
                <h2>Project schedule & calendar</h2>
                <span className="section-count">{filteredEvents.length} records</span>
              </div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search schedule" />
                </label>
                <button className="approve-button" onClick={() => setShowNewEvent(true)}>
                  <FiPlus /> Schedule event
                </button>
              </div>
            </div>

            <div className="proposal-grid">
              {filteredEvents.map((ev) => (
                <article className={`proposal-card ${ev.status === "scheduled" ? "approved" : ""}`} key={ev.id}>
                  <div className="proposal-topline">
                    <span className={`type-pill ${ev.status === "cancelled" ? "orange" : "blue"}`}>
                      {(ev.status || "scheduled").toUpperCase()}
                    </span>
                    <span className="proposal-id">v{ev.version || 1}</span>
                  </div>
                  <h3>{ev.title}</h3>
                  <p className="proposal-detail">
                    {ev.description || (ev.location ? `Location: ${ev.location}` : "Scheduled team session.")}
                  </p>
                  <div className="evidence">
                    <FiCalendar />
                    <div>
                      <q>{formatDate(ev.start)} → {formatDate(ev.end)}</q>
                      <small>
                        Participants: {ev.participants?.length ? ev.participants.join(", ") : "All team members"}
                        {ev.location ? ` · ${ev.location}` : ""}
                      </small>
                    </div>
                  </div>
                  <div className="proposal-meta">
                    <span>{ev.sourceMediaId ? "From recording" : ev.sourceRunId ? "From Transcript Lab" : "Manual"}</span>
                    <span>Updated {formatDate(ev.updatedAt)}</span>
                  </div>
                  <div className="card-actions">
                    {ev.sourceMediaId && (
                      <button className="cancel-button" onClick={() => navigate(`/media/${ev.sourceMediaId}?tab=analysis`)}>
                        Open recording
                      </button>
                    )}
                    {ev.status === "scheduled" ? (
                      <button className="cancel-button" onClick={() => handleToggleEventStatus(ev, "cancelled")}>
                        Cancel event
                      </button>
                    ) : (
                      <button className="approve-button" onClick={() => handleToggleEventStatus(ev, "scheduled")}>
                        Restore event
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>

            {!filteredEvents.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiCalendar /></div>
                <h2>No calendar events scheduled yet</h2>
                <p>Approve a SCHEDULE EVENT proposal from Gemini or add a meeting slot directly.</p>
                <div style={{ display: "inline-flex", gap: 10 }}>
                  <button className="new-meeting-button" onClick={() => selectView("Transcript lab")}>
                    <FiCpu /> Try Transcript Lab
                  </button>
                  <button className="new-meeting-button" onClick={() => setShowNewEvent(true)}>
                    <FiPlus /> Schedule event
                  </button>
                </div>
              </section>
            )}
          </>
        ) : activeView === "Uploaded media" ? (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${hasBusyUploads ? "" : "offline"}`} />
                <div>
                  <strong>{hasBusyUploads ? "Processing media in background" : "Media pipeline idle"}</strong>
                  <span>{hasBusyUploads ? "Auto-refreshing status every 3 seconds" : "Upload an audio or video file to transcribe and analyze"}</span>
                </div>
              </div>
              <div className="status-metric"><span>UPLOADS</span><strong>{uploads.length}</strong></div>
              <div className="status-metric">
                <span>AI ANALYZED</span>
                <strong>{uploads.filter((u) => u.assistantStatus === "completed").length}</strong>
              </div>
              <button className="open-meeting" onClick={() => loadUploads(false)}><FiRefreshCw /> Refresh</button>
            </section>

            <div className="content-toolbar">
              <div>
                <h2>Your uploaded recordings</h2>
                <span className="section-count">{filteredUploads.length} records</span>
              </div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search uploads" />
                </label>
                <button className={`view-toggle ${!isList ? "selected" : ""}`} aria-label="Grid view" onClick={() => setIsList(false)}><FiGrid /></button>
                <button className={`view-toggle ${isList ? "selected" : ""}`} aria-label="List view" onClick={() => setIsList(true)}><FiList /></button>
              </div>
            </div>

            <div className={`proposal-grid ${isList ? "list-view" : ""}`}>
              {filteredUploads.map((item) => (
                <article className={`proposal-card ${item.status === "ready" ? "approved" : ""}`} key={item.id}>
                  <div className="proposal-topline">
                    <span className={`type-pill ${item.kind === "video" ? "purple" : "blue"}`}>
                      {(item.kind || "media").toUpperCase()}
                    </span>
                    <StatusBadge status={item.status} size="xs" />
                  </div>
                  <h3>{item.title || "Untitled recording"}</h3>
                  <p className="proposal-detail">
                    Duration: {formatClock(item.durationSec)} · Size: {formatFileSize(item.sizeBytes)}
                    {item.segmentCount ? ` · ${item.segmentCount} ASR segments` : ""}
                    {item.proposalCount ? ` · ${item.proposalCount} proposals` : ""}
                  </p>
                  <div className="evidence">
                    <FiCalendar />
                    <div>
                      <q>
                        {item.status === "failed" && item.errorMessage
                          ? item.errorMessage
                          : item.assistantStatus === "completed"
                            ? `Gemini (${item.profile || "fast"}) ready${item.proposalCount ? ` · ${item.proposalCount} action proposals` : ""}.`
                            : item.assistantStatus === "failed"
                              ? "Gemini analysis failed; ASR transcript is preserved."
                              : "Open the player to inspect the transcript or run Gemini analysis."}
                      </q>
                      <small>Uploaded {formatDate(item.uploadedAt)}</small>
                    </div>
                  </div>
                  <div className="proposal-meta">
                    <span>Profile: {(item.profile || "fast").toUpperCase()}</span>
                    <span>AI: {item.assistantStatus === "completed" ? "Ready" : item.assistantStatus === "failed" ? "Error" : "Not run"}</span>
                  </div>
                  <div className="card-actions">
                    {item.status === "failed" && (
                      <button className="cancel-button" onClick={() => handleRetryUpload(item)}>
                        <FiRefreshCw /> Retry
                      </button>
                    )}
                    <button className="approve-button" onClick={() => navigate(`/media/${item.id}`)}>
                      Open player
                    </button>
                    <button className="approve-button" onClick={() => navigate(`/media/${item.id}?tab=analysis`)}>
                      AI Analysis
                    </button>
                  </div>
                </article>
              ))}
            </div>

            {!filteredUploads.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiUploadCloud /></div>
                <h2>{query.trim() ? "No matching uploads" : "No uploaded media yet"}</h2>
                <p>
                  {query.trim()
                    ? `No uploaded recording matched "${query.trim()}".`
                    : "Upload a meeting video or WAV/MP3 audio file to run ASR transcription and Gemini analysis."}
                </p>
                <button className="new-meeting-button" onClick={() => setShowUpload(true)}>
                  <FiUploadCloud /> Upload video / audio
                </button>
              </section>
            )}
          </>
        ) : (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${workspace?.currentMeeting ? "" : "offline"}`} />
                <div>
                  <strong>{workspace?.currentMeeting?.name || "No active meeting"}</strong>
                  <span>{workspace?.currentMeeting ? "Meeting available (up to 6 participants)" : "Create or join a meeting to begin"}</span>
                </div>
              </div>
              <div className="status-metric"><span>MEETINGS</span><strong>{meetings.length}</strong></div>
              <div className="status-metric"><span>MAX CAPACITY</span><strong>6 peers</strong></div>
              <button className="open-meeting" onClick={loadWorkspace}><FiRefreshCw /> Refresh</button>
            </section>
            <div className="content-toolbar">
              <div><h2>Your meetings</h2><span className="section-count">{filteredMeetings.length} records</span></div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search meetings" />
                </label>
                <button className="approve-button" onClick={() => setShowJoinMeeting(true)}>
                  Join by ID
                </button>
              </div>
            </div>
            <div className={`proposal-grid ${isList ? "list-view" : ""}`}>
              {filteredMeetings.map((meeting) => {
                const count = Array.isArray(meeting.participants) && meeting.participants.length
                  ? meeting.participants.length
                  : (meeting.user?.emailId ? 2 : 1);
                return (
                  <article className="proposal-card" key={meeting.meetId}>
                    <div className="proposal-topline">
                      <span className="type-pill purple">{meeting.name || "Meeting"}</span>
                      <span className="proposal-id">{meeting.meetId}</span>
                    </div>
                    <h3>{meeting.owner?.emailId === workspace?.user?.emailId ? "Owned meeting" : "Joined meeting"}</h3>
                    <p className="proposal-detail">Created by {meeting.owner?.emailId || "unknown user"}.</p>
                    <div className="evidence">
                      <FiCalendar />
                      <div>
                        <q>WebRTC room with automatic post-meeting AI synthesis.</q>
                        <small>{formatDate(meeting.createdAt)}</small>
                      </div>
                    </div>
                    <div className="proposal-meta">
                      <span><span className="avatar avatar-violet">{initials(meeting.owner?.emailId)}</span>{meeting.owner?.emailId || "Unknown owner"}</span>
                      <span><FiUsers />{count} / 6 participants</span>
                    </div>
                    <div className="card-actions">
                      <button className="approve-button" onClick={() => navigate(`/meet/${meeting.meetId}`)}>Join video meeting</button>
                      <button className="approve-button" onClick={() => { navigator.clipboard?.writeText(meeting.meetId); notify("Copied meeting ID."); }}>Copy ID</button>
                    </div>
                  </article>
                );
              })}
            </div>
            {!filteredMeetings.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiFileText /></div>
                <h2>No meetings found</h2>
                <p>Create or join a meeting to start video.</p>
                <button className="new-meeting-button" onClick={() => setShowNewMeeting(true)}><FiPlus /> Create meeting</button>
              </section>
            )}
          </>
        )}
      </main>

      {showNewTask && (
        <div className="workspace-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setShowNewTask(false)}>
          <form className="meeting-modal" onSubmit={handleCreateManualTask}>
            <button type="button" className="modal-close" onClick={() => setShowNewTask(false)}><FiX /></button>
            <div className="modal-icon"><FiCheckCircle /></div>
            <h2>Add task / deadline</h2>
            <p>Save a deliverable directly to your workspace MongoDB board.</p>
            <label>Task title<input required autoFocus value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="e.g. Deploy Azure VM with Caddy HTTPS" /></label>
            <label>Assignee / Owner<input value={taskOwner} onChange={(e) => setTaskOwner(e.target.value)} placeholder="e.g. Tri" /></label>
            <label>Deadline (optional)<input type="datetime-local" value={taskDeadlineLocal} onChange={(e) => setTaskDeadlineLocal(e.target.value)} /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => setShowNewTask(false)}>Cancel</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? "Saving..." : "Save task"}</button>
            </div>
          </form>
        </div>
      )}

      {showNewEvent && (
        <div className="workspace-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setShowNewEvent(false)}>
          <form className="meeting-modal" onSubmit={handleCreateManualEvent}>
            <button type="button" className="modal-close" onClick={() => setShowNewEvent(false)}><FiX /></button>
            <div className="modal-icon"><FiCalendar /></div>
            <h2>Schedule calendar event</h2>
            <p>Add a validated time slot (end time must be strictly after start time).</p>
            <label>Event title<input required autoFocus value={eventTitle} onChange={(e) => setEventTitle(e.target.value)} placeholder="e.g. Sprint Demo Rehearsal" /></label>
            <label>Start time *<input required type="datetime-local" value={eventStartLocal} onChange={(e) => setEventStartLocal(e.target.value)} /></label>
            <label>End time *<input required type="datetime-local" value={eventEndLocal} onChange={(e) => setEventEndLocal(e.target.value)} /></label>
            <label>Participants (comma-separated)<input value={eventParticipants} onChange={(e) => setEventParticipants(e.target.value)} placeholder="e.g. Tri, Quan, Minh" /></label>
            <label>Location / Meeting link<input value={eventLocation} onChange={(e) => setEventLocation(e.target.value)} placeholder="e.g. Connect Room" /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => setShowNewEvent(false)}>Cancel</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? "Scheduling..." : "Schedule event"}</button>
            </div>
          </form>
        </div>
      )}

      {showNewMeeting && (
        <div className="workspace-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowNewMeeting(false)}>
          <form className="meeting-modal" onSubmit={createMeeting}>
            <button type="button" className="modal-close" onClick={() => setShowNewMeeting(false)}><FiX /></button>
            <div className="modal-icon"><FiUploadCloud /></div>
            <h2>Create a meeting</h2>
            <p>This creates a real WebRTC meeting room stored in MongoDB.</p>
            <label>Meeting name<input required autoFocus value={meetingName} onChange={(event) => setMeetingName(event.target.value)} placeholder="Meeting name" /></label>
            <label>Meeting password<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Exactly 6 characters" /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => setShowNewMeeting(false)}>Cancel</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? "Creating..." : "Create meeting"} <FiChevronRight /></button>
            </div>
          </form>
        </div>
      )}

      {showJoinMeeting && (
        <div className="workspace-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowJoinMeeting(false)}>
          <form className="meeting-modal" onSubmit={joinMeeting}>
            <button type="button" className="modal-close" onClick={() => setShowJoinMeeting(false)}><FiX /></button>
            <div className="modal-icon"><FiChevronRight /></div>
            <h2>Join a meeting</h2>
            <p>Enter the meeting ID and password shared by the host.</p>
            <label>Meeting ID<input required autoFocus value={meetingId} onChange={(event) => setMeetingId(event.target.value)} placeholder="Meeting ID" /></label>
            <label>Meeting password<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Exactly 6 characters" /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => setShowJoinMeeting(false)}>Cancel</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? "Joining..." : "Join meeting"} <FiChevronRight /></button>
            </div>
          </form>
        </div>
      )}

      {toast && <div className="workspace-toast">{toast}</div>}
    </div>
  );
}

export default Workspace;
