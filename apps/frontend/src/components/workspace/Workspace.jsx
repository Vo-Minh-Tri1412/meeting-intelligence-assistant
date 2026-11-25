import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { gsap } from "gsap";
import {
  FiActivity, FiCalendar, FiCheckCircle, FiChevronRight, FiClock, FiCpu,
  FiFileText, FiFilm, FiFolder, FiGrid, FiList, FiPlus,
  FiRefreshCw, FiSearch, FiUsers, FiX,
} from "react-icons/fi";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  createMeetApiCall, joinMeetApiCall, updateProfileApiCall, workspaceApiCall,
  trashMeetingsApiCall, restoreMeetingsApiCall,
} from "../../service/apiCalls";
import { listMedia, retryMedia, mediaError, trashMedia, restoreMedia } from "../../service/mediaApi";
import { emitMediaTrash, onMediaTrash, trashLabel } from "../../service/mediaTrash";
import { showUndo } from "../../service/undoBus";
import { SelectBox, SelectionToolbar } from "./SelectionControls";
import { canDeleteMedia, pruneSelection, selectableIds, toggleAll, toggleId } from "./mediaSelection";
import {
  actionsError, applyProposal, getActionsState, localInputToIsoWithOffset,
  updateEventItem, updateTaskItem,
  trashTasks, restoreTasks,
} from "../../service/actionsApi";
import { listProjects } from "../../service/projectsApi";
import { decideLiveProposal, listCalendarDrafts } from "../../service/liveApi";
import { applyPayloadFromCard } from "../meeting/live/liveState.js";
import { formatClock, formatFileSize } from "../../lib/format";
import {
  formatDirectoryEmailLabel,
  lookupDirectoryName,
  upsertDirectoryDisplayName,
} from "../../lib/memberDirectory";
import StatusBadge, { PROCESSING_STATUSES } from "../common/StatusBadge";
import { useAuth } from "../conextAPI/authContext";
import "./Workspace.css";
import AccountMenu from "../shell/AccountMenu";
import { useI18n } from "../../i18n/I18nProvider";
import TranscriptLabPanel from "./TranscriptLabPanel";
import ProjectsPanel from "./ProjectsPanel";
import ScheduleCalendar from "./ScheduleCalendar";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { tn } from "../../i18n/I18nProvider";
import { CommsProvider } from "../comms/CommsProvider";
import HeaderComms from "../comms/HeaderComms";
import ChatDrawer from "../comms/ChatDrawer";
import MessagesPage from "../comms/MessagesPage";
import NotificationsPage from "../comms/NotificationsPage";
import "../comms/comms.css";

const formatDate = (value) => {
  if (!value) return i18nT("No date set");
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? i18nT("Invalid date") : date.toLocaleString(uiLocale());
};

const initials = (label = "") => (label || "U").trim().slice(0, 2).toUpperCase();

const VIEW_MAP = {
  projects: "Projects",
  tasks: "Tasks & deadlines",
  schedule: "Schedule",
  lab: "Transcript lab",
  uploads: "Uploaded media",
  meetings: "Meetings",
  messages: "Messages",
  notifications: "Notifications",
};

const VIEW_TO_PARAM = {
  Messages: "messages",
  Notifications: "notifications",
  Projects: "projects",
  "Tasks & deadlines": "tasks",
  Schedule: "schedule",
  "Transcript lab": "lab",
  "Uploaded media": "uploads",
  Meetings: "meetings",
};

function Workspace() {
  const { loggedIn, logoutHandle } = useAuth();
  const { t, tServer } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = VIEW_MAP[searchParams.get("view")] || "Tasks & deadlines";
  const [activeView, setActiveView] = useState(initialView);
  const [workspace, setWorkspace] = useState(null);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState(
    () => window.localStorage.getItem("mia_selected_project_id") || "",
  );
  const [uploads, setUploads] = useState([]);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [selectingMeetings, setSelectingMeetings] = useState(false);
  const [selectedMeetingIds, setSelectedMeetingIds] = useState(() => new Set());
  const [deletingMeetings, setDeletingMeetings] = useState(false);
  const [selectingTasks, setSelectingTasks] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState(() => new Set());
  const [deletingTasks, setDeletingTasks] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [events, setEvents] = useState([]);
  const [calendarDrafts, setCalendarDrafts] = useState([]);
  const [savingDraft, setSavingDraft] = useState(null);
  const [transcriptRuns, setTranscriptRuns] = useState([]);
  const [query, setQuery] = useState("");

  // Modals
  const [showNewMeeting, setShowNewMeeting] = useState(false);
  const [showJoinMeeting, setShowJoinMeeting] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [showNewEvent, setShowNewEvent] = useState(false);
  // Display name: double-click the name in the sidebar to rename inline.
  const [editingName, setEditingName] = useState(false);
  const [displayNameDraft, setDisplayNameDraft] = useState("");

  // Modal shared project scope
  const [modalProjectId, setModalProjectId] = useState("");

  // Meeting modal state
  const [meetingName, setMeetingName] = useState("");
  const [meetingPurpose, setMeetingPurpose] = useState("");
  const [meetingAgenda, setMeetingAgenda] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("");
  const [micCapacity,setMicCapacity]=useState("");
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
  const [closingModal, setClosingModal] = useState("");

  const closeWorkspaceModal = useCallback((name, setter) => {
    if (closingModal) return;
    const backdrop = document.querySelector(".workspace-modal-backdrop");
    const modal = backdrop?.querySelector(".meeting-modal");
    if (!backdrop || !modal || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setter(false);
      return;
    }
    setClosingModal(name);
    gsap.timeline({
      onComplete: () => {
        setter(false);
        setClosingModal("");
      },
    })
      .to(modal, { opacity: 0, y: 12, scale: 0.98, duration: 0.2, ease: "power2.in" })
      .to(backdrop, { opacity: 0, duration: 0.16, ease: "power1.in" }, "-=0.1");
  }, [closingModal]);

  useLayoutEffect(() => {
    const root = document.querySelector(".workspace-shell");
    if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;

    const hoverHandlers = [];
    const context = gsap.context(() => {
      const intro = gsap.timeline({ defaults: { ease: "power3.out" } });
      intro
        .from(".workspace-sidebar", { x: -24, opacity: 0, duration: 0.55, clearProps: "transform,opacity" })
        // clearProps: a leftover inline transform makes .header-actions a stacking context that traps
        // the avatar menu under .workspace-view-content (menu visible but not clickable).
        .from(".workspace-header > *", { y: 16, opacity: 0, duration: 0.4, stagger: 0.08, clearProps: "transform,opacity" }, "-=0.25")
        .from(".workspace-main > .status-strip, .workspace-main > .content-toolbar", {
          y: 18,
          opacity: 0,
          duration: 0.4,
          stagger: 0.08,
        }, "-=0.18")
        .from(".proposal-card, .transcript-preview, .empty-state-panel", {
          y: 18,
          opacity: 0,
          duration: 0.38,
          stagger: 0.06,
          clearProps: "transform",
        }, "-=0.16");

      gsap.utils.toArray(".proposal-card, .status-strip, .new-meeting-button, .workspace-nav button, .view-toggle, .icon-button")
        .forEach((element) => {
          const target = element;
          const isNavItem = target.closest(".workspace-nav");
          const lift = target.classList.contains("proposal-card") ? -5 : 0;
          const hoverScale = isNavItem ? 1 : target.classList.contains("proposal-card") ? 1.01 : 1;
          const onEnter = () => {
            gsap.to(target, { y: lift, scale: hoverScale, duration: 0.22, ease: "power2.out", overwrite: true });
          };
          const onLeave = () => {
            gsap.to(target, { y: 0, scale: 1, duration: 0.28, ease: "power2.out", overwrite: true });
          };
          target.addEventListener("mouseenter", onEnter);
          target.addEventListener("mouseleave", onLeave);
          hoverHandlers.push({ target, onEnter, onLeave });
        });
    }, root);

    return () => {
      hoverHandlers.forEach(({ target, onEnter, onLeave }) => {
        target.removeEventListener("mouseenter", onEnter);
        target.removeEventListener("mouseleave", onLeave);
      });
      context.revert();
    };
  }, []);

  useLayoutEffect(() => {
    const backdrop = document.querySelector(".workspace-modal-backdrop");
    const modal = backdrop?.querySelector(".meeting-modal");
    if (!backdrop || !modal || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const context = gsap.context(() => {
      gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.2, ease: "power2.out" });
      gsap.fromTo(modal, { opacity: 0, y: 24, scale: 0.95 }, {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.36,
        ease: "back.out(1.35)",
        delay: 0.04,
      });
    }, backdrop);
    return () => context.revert();
  }, [showNewTask, showNewEvent, showNewMeeting, showJoinMeeting]);

  useLayoutEffect(() => {
    const content = document.querySelector(".workspace-view-content");
    if (!content || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const context = gsap.context(() => {
      gsap.fromTo(content, { opacity: 0, y: 8 }, {
        opacity: 1,
        y: 0,
        duration: 0.28,
        ease: "power2.out",
        clearProps: "transform",
      });
    }, content);
    return () => context.revert();
  }, [activeView]);

  const notify = (msg) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 2800);
  };

  const handleSelectProject = useCallback((nextId) => {
    const clean = nextId || "";
    setSelectedProjectId(clean);
    if (clean) {
      window.localStorage.setItem("mia_selected_project_id", clean);
    } else {
      window.localStorage.removeItem("mia_selected_project_id");
    }
  }, []);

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

  const loadActions = useCallback(async () => {
    try {
      const state = await getActionsState();
      setTasks(state.tasks || []);
      setEvents(state.events || []);
      setTranscriptRuns(state.transcriptRuns || []);
      if (Array.isArray(state.projects)) {
        setProjects(state.projects);
      }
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
      const [response, mediaItems, actionState, projectItems] = await Promise.all([
        workspaceApiCall(),
        listMedia().catch(() => []),
        getActionsState().catch(() => ({ tasks: [], events: [], transcriptRuns: [], projects: [] })),
        listProjects().catch(() => null),
      ]);
      const wsData = response.data;
      setWorkspace(wsData);
      setUploads(mediaItems);
      setTasks(actionState.tasks || []);
      setEvents(actionState.events || []);
      setTranscriptRuns(actionState.transcriptRuns || []);
      const mergedProjects = projectItems || actionState.projects || wsData?.projects || [];
      setProjects(mergedProjects);
      setDisplayNameDraft(wsData?.user?.displayName || "");
    } catch (requestError) {
      if (requestError.response?.status === 403) {
        logoutHandle();
        navigate("/login", { replace: true });
      } else {
        setError((requestError.response?.data?.msg ? tServer(requestError.response.data.msg) : t("Unable to load workspace data.")));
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

  // Clear stale selectedProjectId if project was deleted
  useEffect(() => {
    if (!loading && selectedProjectId && projects.length > 0) {
      if (!projects.some((p) => p.id === selectedProjectId)) {
        handleSelectProject("");
      }
    }
  }, [loading, projects, selectedProjectId, handleSelectProject]);

  const hasBusyUploads = uploads.some((item) => PROCESSING_STATUSES.includes(item.status));
  useEffect(() => {
    if (!loggedIn || !hasBusyUploads) return undefined;
    const timer = window.setInterval(() => loadUploads(true), 3000);
    return () => window.clearInterval(timer);
  }, [loggedIn, hasBusyUploads, loadUploads]);

  // Periodic live sync so non-host members automatically receive host-approved tasks, events, and shared recordings
  useEffect(() => {
    if (!loggedIn) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        loadActions();
        loadUploads(true);
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loggedIn, loadActions, loadUploads]);

  // Undo from the toast (here or after deleting on the player page) brings items back.
  useEffect(() => onMediaTrash((event) => {
    if (event.kind === "restored") loadUploads(true);
  }), [loadUploads]);

  const projectsById = useMemo(() => {
    const map = {};
    for (const p of projects) map[p.id] = p;
    return map;
  }, [projects]);

  const activeProject = selectedProjectId ? projectsById[selectedProjectId] || null : null;
  const memberDirectory = workspace?.memberDirectory || {};

  const resolveEmailLabel = useCallback(
    (email) => formatDirectoryEmailLabel(memberDirectory, email),
    [memberDirectory],
  );

  // Project-scoped collections
  const meetings = workspace?.meetings || [];
  const scopedTasks = useMemo(
    () => (selectedProjectId ? tasks.filter((t) => t.projectId === selectedProjectId) : tasks),
    [tasks, selectedProjectId],
  );
  const scopedEvents = useMemo(
    () => (selectedProjectId ? events.filter((e) => e.projectId === selectedProjectId) : events),
    [events, selectedProjectId],
  );
  useEffect(() => {
    if (!loggedIn || activeView !== "Schedule") return undefined;
    let stale = false;
    const refresh = () => listCalendarDrafts().then((drafts) => {
      if (!stale) setCalendarDrafts(drafts);
    }).catch(() => {});
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => { stale = true; window.clearInterval(timer); };
  }, [activeView, loggedIn]);

  const scheduledDrafts = useMemo(() => calendarDrafts
    .filter((draft) => (!selectedProjectId || draft.projectId === selectedProjectId)
      && !events.some((event) => event.appliedProposalIds?.includes(draft.id)))
    .map((draft) => ({ ...draft.proposal, id: draft.id, status: "draft", projectId: draft.projectId, draft })),
  [calendarDrafts, events, selectedProjectId]);

  async function approveCalendarDraft(entry) {
    if (savingDraft) return;
    setSavingDraft(entry.id);
    setError("");
    try {
      const draft = entry.draft;
      await applyProposal(applyPayloadFromCard(draft, draft.meetingId));
      setCalendarDrafts((rows) => rows.filter(({ id }) => id !== draft.id));
      await decideLiveProposal(draft.meetingId, draft.id, "applied");
    } catch (error) {
      setError(actionsError(error));
    } finally {
      await loadActions();
      setSavingDraft(null);
    }
  }
  const scopedUploads = useMemo(
    () => (selectedProjectId ? uploads.filter((u) => u.projectId === selectedProjectId) : uploads),
    [uploads, selectedProjectId],
  );
  const scopedMeetings = useMemo(
    () => (selectedProjectId ? meetings.filter((m) => m.projectId === selectedProjectId) : meetings),
    [meetings, selectedProjectId],
  );
  const scopedRuns = useMemo(
    () => (selectedProjectId ? transcriptRuns.filter((r) => r.projectId === selectedProjectId) : transcriptRuns),
    [transcriptRuns, selectedProjectId],
  );

  const openTasksCount = scopedTasks.filter((t) => t.status === "open").length;
  const scheduledEventsCount = scopedEvents.filter((e) => e.status === "scheduled").length;

  const filteredMeetings = useMemo(() => scopedMeetings.filter((meeting) => {
    const projName = meeting.projectId ? projectsById[meeting.projectId]?.name || "" : "";
    return `${meeting.name || ""} ${meeting.meetId || ""} ${meeting.owner?.emailId || ""} ${projName}`
      .toLowerCase().includes(query.toLowerCase());
  }), [scopedMeetings, projectsById, query]);

  const filteredUploads = useMemo(() => scopedUploads
    .filter((item) => {
      const projName = item.projectId ? projectsById[item.projectId]?.name || "" : "";
      return `${item.title || ""} ${item.kind || ""} ${item.status || ""} ${projName}`
        .toLowerCase().includes(query.toLowerCase());
    })
    .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt)),
  [scopedUploads, projectsById, query]);

  useEffect(() => {
    setSelectedIds((current) => (current.size ? pruneSelection(current, filteredUploads) : current));
  }, [filteredUploads]);

  const exitSelecting = () => { setSelecting(false); setSelectedIds(new Set()); };
  const deleteSelected = async () => {
    const ids = [...selectedIds];
    if (!ids.length || deleting) return;
    setDeleting(true);
    try {
      const result = await trashMedia(ids);
      const titles = ids.map((id) => uploads.find((item) => item.id === id)?.title || "");
      setUploads((list) => list.filter((item) => !ids.includes(item.id)));
      showUndo({
        label: trashLabel(titles),
        durationMs: result.undoWindowMs,
        restoredLabel: "Media restored.",
        undo: async () => { await restoreMedia(ids); emitMediaTrash("restored", { ids }); },
      });
      exitSelecting();
    } catch (requestError) {
      setError(mediaError(requestError));
    } finally {
      setDeleting(false);
    }
  };
  const selectableCount = selectableIds(filteredUploads).length;

  // Meetings: same multi-select delete; only the host (owner) may delete.
  const myEmail = String(workspace?.user?.emailId || "").toLowerCase();
  const meetingRows = useMemo(() => filteredMeetings.map((meeting) => ({
    id: meeting.meetId,
    isHost: String(meeting.owner?.emailId || "").toLowerCase() === myEmail,
  })), [filteredMeetings, myEmail]);
  useEffect(() => {
    setSelectedMeetingIds((current) => (current.size ? pruneSelection(current, meetingRows) : current));
  }, [meetingRows]);
  const exitSelectingMeetings = () => { setSelectingMeetings(false); setSelectedMeetingIds(new Set()); };
  const reloadMeetings = async () => setWorkspace((await workspaceApiCall()).data);
  const deleteSelectedMeetings = async () => {
    const ids = [...selectedMeetingIds];
    if (!ids.length || deletingMeetings) return;
    setDeletingMeetings(true);
    setError("");
    try {
      const result = await trashMeetingsApiCall(ids);
      const names = ids.map((id) => meetings.find((m) => m.meetId === id)?.name || "");
      setWorkspace((current) => current && ({
        ...current,
        meetings: (current.meetings || []).filter((m) => !ids.includes(m.meetId)),
        currentMeeting: ids.includes(current.currentMeeting?.meetId) ? null : current.currentMeeting,
      }));
      showUndo({
        label: trashLabel(names, "meetings"),
        durationMs: result.undoWindowMs,
        restoredLabel: "Meeting restored.",
        undo: async () => { await restoreMeetingsApiCall(ids); await reloadMeetings(); },
      });
      exitSelectingMeetings();
    } catch (requestError) {
      setError((requestError.response?.data?.msg ? tServer(requestError.response.data.msg) : t("Couldn't delete the meeting. Please try again.")));
    } finally {
      setDeletingMeetings(false);
    }
  };
  const selectableMeetingCount = selectableIds(meetingRows).length;


  const filteredTasks = useMemo(() => scopedTasks
    .filter((t) => {
      const projName = t.projectId ? projectsById[t.projectId]?.name || "" : "";
      return `${t.title || ""} ${t.owner || ""} ${t.status || ""} ${t.description || ""} ${projName}`
        .toLowerCase().includes(query.toLowerCase());
    }),
  [scopedTasks, projectsById, query]);

  // Tasks: delete is allowed for the task owner or the project owner (server flag canManage).
  const taskRows = useMemo(() => filteredTasks.map((task) => ({ id: task.id, isHost: task.canManage !== false })),
    [filteredTasks]);
  useEffect(() => {
    setSelectedTaskIds((current) => (current.size ? pruneSelection(current, taskRows) : current));
  }, [taskRows]);
  const exitSelectingTasks = () => { setSelectingTasks(false); setSelectedTaskIds(new Set()); };
  const deleteSelectedTasks = async () => {
    const ids = [...selectedTaskIds];
    if (!ids.length || deletingTasks) return;
    setDeletingTasks(true);
    setError("");
    try {
      const result = await trashTasks(ids);
      const titles = ids.map((id) => tasks.find((t) => t.id === id)?.title || "");
      setTasks((list) => list.filter((t) => !ids.includes(t.id)));
      showUndo({
        label: trashLabel(titles, "tasks"),
        durationMs: result.undoWindowMs,
        restoredLabel: "Task restored.",
        undo: async () => { await restoreTasks(ids); await loadActions(); },
      });
      exitSelectingTasks();
    } catch (requestError) {
      setError(actionsError(requestError));
    } finally {
      setDeletingTasks(false);
    }
  };
  const selectableTaskCount = selectableIds(taskRows).length;

  // A task can only be assigned to members of its project (yourself when there is no project).
  const assigneeOptions = useMemo(() => {
    const me = workspace?.user?.emailId || "";
    const proj = modalProjectId ? projectsById[modalProjectId] : null;
    const people = proj
      ? (proj.members || []).filter((m) => m.email)
      : (me ? [{ name: workspace?.user?.displayName || me.split("@")[0], email: me }] : []);
    return people.map((m) => ({
      value: `${m.name} <${m.email}>`,
      label: m.email.toLowerCase() === me.toLowerCase() ? `${m.name} ${i18nT("(You)")}` : m.name,
    }));
  }, [modalProjectId, projectsById, workspace?.user?.emailId, workspace?.user?.displayName]);

  const openNewTaskModal = (prefillDateKey = "") => {
    setModalProjectId(selectedProjectId || "");
    setTaskOwner("");
    if (prefillDateKey && typeof prefillDateKey === "string") {
      setTaskDeadlineLocal(`${prefillDateKey}T17:00`);
    } else {
      setTaskDeadlineLocal("");
    }
    setShowNewTask(true);
  };

  const openNewEventModal = (prefillDateKey = "") => {
    setModalProjectId(selectedProjectId || "");
    if (prefillDateKey && typeof prefillDateKey === "string") {
      setEventStartLocal(`${prefillDateKey}T09:00`);
      setEventEndLocal(`${prefillDateKey}T10:00`);
    } else {
      setEventStartLocal("");
      setEventEndLocal("");
    }
    if (selectedProjectId && projectsById[selectedProjectId]) {
      const names = (projectsById[selectedProjectId].members || [])
        .map((m) => (m.email ? `${m.name} <${m.email}>` : m.name))
        .filter(Boolean);
      setEventParticipants(names.join(", "));
    }
    setShowNewEvent(true);
  };

  const openNewMeetingModal = (forProjectId = "") => {
    const pid = typeof forProjectId === "string" && forProjectId ? forProjectId : (selectedProjectId || "");
    setModalProjectId(pid);
    if (pid && projectsById[pid] && !meetingName) {
      setMeetingName(`${projectsById[pid].name} Sync`);
    }
    setShowNewMeeting(true);
  };

  const handleSaveDisplayName = async (event) => {
    event?.preventDefault();
    const trimmed = displayNameDraft.trim();
    if (trimmed === (workspace?.user?.displayName || "")) {
      setEditingName(false);
      return;
    }
    if (trimmed.length < 2) {
      setError(t("Display name must be at least 2 characters."));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await updateProfileApiCall({ displayName: trimmed });
      const updatedName = res.data?.displayName || trimmed;
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, displayName: updatedName },
              memberDirectory: upsertDirectoryDisplayName(
                prev.memberDirectory,
                prev.user?.emailId,
                updatedName,
              ),
            }
          : prev,
      );
      setEditingName(false);
      notify(i18nT("Display name updated to \"{updatedName}\".", { updatedName }));
    } catch (err) {
      setError((err.response?.data?.msg ? tServer(err.response.data.msg) : t("Unable to update display name.")));
    } finally {
      setSaving(false);
    }
  };

  const handleRetryUpload = async (mediaItem) => {
    setError("");
    try {
      await retryMedia(mediaItem.id, { profile: "deep" });
      await loadUploads(true);
      notify(t("Re-queued media processing."));
    } catch (requestError) {
      setError(mediaError(requestError));
    }
  };

  const handleToggleTaskStatus = async (task, nextStatus) => {
    setError("");
    try {
      await updateTaskItem(task.id, { status: nextStatus });
      await loadActions();
      notify(i18nT("Task marked as {nextStatus}.", { nextStatus }));
    } catch (err) {
      setError(actionsError(err));
    }
  };

  const handleAssignTaskProject = async (task, nextProjectId) => {
    setError("");
    try {
      await updateTaskItem(task.id, { projectId: nextProjectId || null });
      await loadActions();
      notify(nextProjectId ? "Task linked to project." : "Task moved to personal workspace.");
    } catch (err) {
      setError(actionsError(err));
    }
  };

  const handleToggleEventStatus = async (ev, nextStatus) => {
    setError("");
    try {
      await updateEventItem(ev.id, { status: nextStatus });
      await loadActions();
      if (nextStatus === "cancelled") {
        const previous = ev.status && ev.status !== "cancelled" ? ev.status : "scheduled";
        showUndo({
          label: t("Event “{title}” cancelled", { title: ev.title || t("untitled") }),
          restoredLabel: "Event restored.",
          undo: async () => { await updateEventItem(ev.id, { status: previous }); await loadActions(); },
        });
      } else {
        notify(t("Event restored."));
      }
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
        projectId: modalProjectId || undefined,
        title: taskTitle.trim(),
        owner: taskOwner.trim() || null,
        deadline: localInputToIsoWithOffset(taskDeadlineLocal),
      });
      setTaskTitle("");
      setTaskOwner("");
      setTaskDeadlineLocal("");
      setShowNewTask(false);
      await loadActions();
      notify(t("Task added to workspace & calendar."));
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
        projectId: modalProjectId || undefined,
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
      notify(t("Event added to schedule."));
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
      await createMeetApiCall({
        name: meetingName.trim(),
        micCapacity:micCapacity?Number(micCapacity):undefined,
        password,
        projectId: modalProjectId || undefined,
        purpose: meetingPurpose.trim() || undefined,
        agenda: meetingAgenda.split("\n").map((item) => item.trim()).filter(Boolean),
        durationMinutes: durationMinutes ? Number(durationMinutes) : undefined,
      });
      setMeetingName("");setMicCapacity("");setMeetingPurpose("");
      setMeetingAgenda("");setDurationMinutes("");
      setPassword("");
      setShowNewMeeting(false);
      notify(t("Meeting created successfully."));
      await loadWorkspace();
    } catch (requestError) {
      setError((requestError.response?.data?.msg ? tServer(requestError.response.data.msg) : t("Unable to create meeting.")));
    } finally {
      setSaving(false);
    }
  };

  const joinMeeting = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const trimmedId = meetingId.trim();
      await joinMeetApiCall({ meetId: trimmedId, password });
      setMeetingId("");
      setPassword("");
      setShowJoinMeeting(false);
      await loadWorkspace();
      navigate(`/meet/${trimmedId}`);
    } catch (requestError) {
      setError((requestError.response?.data?.msg ? tServer(requestError.response.data.msg) : t("Unable to join meeting.")));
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

  const signedInName =
    workspace?.user?.displayName ||
    lookupDirectoryName(memberDirectory, workspace?.user?.emailId) ||
    (workspace?.user?.emailId ? workspace.user.emailId.split("@")[0] : "Loading account");

  return (
    <CommsProvider me={workspace?.user?.emailId || ""} onProjectsChanged={loadWorkspace}>
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand">
          <div className="brand-mark"><FiActivity /></div>
          <div><strong>{t("Connect")}</strong><span>{t("Meeting Intelligence")}</span></div>
        </div>

        <div className="workspace-project">
          {editingName ? (
            <form onSubmit={handleSaveDisplayName}>
              <input
                autoFocus
                className="sidebar-name-input"
                aria-label={t("Display name")}
                maxLength={80}
                disabled={saving}
                value={displayNameDraft}
                onChange={(e) => setDisplayNameDraft(e.target.value)}
                onBlur={() => handleSaveDisplayName()}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingName(false); }}
              />
            </form>
          ) : (
            <span
              className="sidebar-name"
              title={t("Double-click to rename")}
              onDoubleClick={() => {
                setDisplayNameDraft(workspace?.user?.displayName || signedInName);
                setEditingName(true);
              }}
            >
              {signedInName}
            </span>
          )}

          <div style={{ marginTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="eyebrow">{t("PROJECT SCOPE")}</span>
              <button
                type="button"
                onClick={() => selectView("Projects")}
                style={{ border: 0, background: "none", color: "#93a8ff", fontSize: 10, fontWeight: 700, cursor: "pointer", padding: 0 }}
              >
                {t("Manage")}
              </button>
            </div>
            <select
              aria-label={t("Workspace project filter")}
              className="sidebar-scope-select"
              value={selectedProjectId}
              onChange={(e) => handleSelectProject(e.target.value)}
            >
              <option value="">{t("All projects (")}{projects.length})</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({(p.members || []).length})
                </option>
              ))}
            </select>
          </div>
        </div>

        <nav className="workspace-nav" aria-label={t("Workspace views")}>
          {[
            ["Projects", FiFolder, projects.length],
            ["Tasks & deadlines", FiCheckCircle, openTasksCount],
            ["Schedule", FiCalendar, scheduledEventsCount],
            ["Transcript lab", FiCpu, scopedRuns.length],
            ["Uploaded media", FiFilm, scopedUploads.length],
            ["Meetings", FiFileText, scopedMeetings.length],
          ].map(([label, Icon, count]) => (
            <Fragment key={label}>
              <button
                className={activeView === label ? "active" : ""}
                onClick={() => selectView(label)}
              >
                <Icon />
                <span>{t(label)}</span>
                {count ? <b>{count}</b> : null}
              </button>
              {label === "Meetings" && (
                <div className="nav-members" aria-label={t("Current meeting members")}>
                  <div className="team-label"><FiUsers /> {t("Current meeting members")}</div>
                  {meetingMembers.length ? meetingMembers.map((email) => {
                    const memberLabel = resolveEmailLabel(email);
                    return (
                      <div className="mini-person" key={email} title={email}>
                        <span className="avatar avatar-violet">{initials(memberLabel)}</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{memberLabel}</span>
                        <i />
                      </div>
                    );
                  }) : <p className="sidebar-empty">{t("No active meeting")}</p>}
                </div>
              )}
            </Fragment>
          ))}
        </nav>
      </aside>

      <main className="workspace-main">
        <header className="workspace-header">
          <div>
            <h1>{t(activeView)}</h1>
          </div>
          <div className="header-actions">
            <button className="icon-button" aria-label={t("Refresh workspace")} title={t("Refresh")} onClick={loadWorkspace}>
              <FiRefreshCw />
            </button>
            <button className="new-meeting-button" onClick={() => openNewMeetingModal()}>
              <FiPlus /> {t("New meeting")}
            </button>
            <HeaderComms onSeeAllNotifications={() => selectView("Notifications")} />
            <AccountMenu />
          </div>
        </header>

        <div className="workspace-view-content">
        {activeProject && !["Projects", "Messages", "Notifications"].includes(activeView) && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 18,
              padding: "10px 16px",
              borderRadius: 10,
              background: "#eef0ff",
              border: "1px solid #d6dcff",
              fontSize: 12,
              color: "#2b3a67",
            }}
          >
            <span>
              <strong style={{ color: "#485bd5" }}>{t("Active project filter:")}</strong> {activeProject.name} ·{" "}
              {tn((activeProject.members || []).length, "{count} team member", "{count} team members")}
            </span>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                onClick={() => selectView("Projects")}
                style={{ border: 0, background: "none", color: "#485bd5", fontWeight: 700, cursor: "pointer", fontSize: 12 }}
              >
                {t("Edit roster")}
              </button>
              <button
                type="button"
                onClick={() => handleSelectProject("")}
                style={{ border: 0, background: "none", color: "#64748b", fontWeight: 600, cursor: "pointer", fontSize: 12 }}
              >
                {t("Show all projects ✕")}
              </button>
            </div>
          </div>
        )}

        {error && <div className="workspace-error" role="alert">{error}</div>}

        {loading ? (
          <section className="empty-state-panel">
            <div className="empty-icon"><FiRefreshCw /></div>
            <h2>{t("Loading workspace")}</h2>
          </section>
        ) : activeView === "Messages" ? (
          <MessagesPage />
        ) : activeView === "Notifications" ? (
          <NotificationsPage />
        ) : activeView === "Projects" ? (
          <ProjectsPanel
            projects={projects}
            tasks={tasks}
            events={events}
            uploads={uploads}
            meetings={meetings}
            currentUser={workspace?.user}
            selectedProjectId={selectedProjectId}
            onSelectProject={handleSelectProject}
            onProjectsChanged={loadWorkspace}
            onStartProjectMeeting={(projId) => openNewMeetingModal(projId)}
            notify={notify}
          />
        ) : activeView === "Transcript lab" ? (
          <TranscriptLabPanel
            tasks={scopedTasks}
            events={scopedEvents}
            runs={scopedRuns}
            projects={projects}
            selectedProjectId={selectedProjectId}
            onStateChanged={loadActions}
          />
        ) : activeView === "Tasks & deadlines" ? (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${openTasksCount ? "" : "offline"}`} />
                <div>
                  <strong>{openTasksCount ? `${openTasksCount} open tasks in progress` : i18nT("All tasks clear")}</strong>
                </div>
              </div>
              <div className="status-metric"><span>{t("OPEN")}</span><strong>{openTasksCount}</strong></div>
              <div className="status-metric">
                <span>{t("COMPLETED")}</span>
                <strong>{scopedTasks.filter((t) => t.status === "completed").length}</strong>
              </div>
              <button className="open-meeting" onClick={() => openNewTaskModal()}><FiPlus /> {t("Add task")}</button>
            </section>

            <div className="content-toolbar">
              <div>
                <h2>{t("Project tasks & deadlines")}</h2>
                <span className="section-count">{filteredTasks.length} {t("records")}</span>
              </div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search tasks, owners, projects")} />
                </label>
                <SelectionToolbar
                  selecting={selectingTasks} selectedCount={selectedTaskIds.size}
                  selectableCount={selectableTaskCount} deleting={deletingTasks}
                  onStart={() => setSelectingTasks(true)} onCancel={exitSelectingTasks} onDelete={deleteSelectedTasks}
                  onToggleAll={() => setSelectedTaskIds((current) => toggleAll(current, taskRows))}
                  emptyHint={i18nT("No tasks you can delete")}
                />
                <button className="approve-button" onClick={() => openNewTaskModal()}>
                  <FiPlus /> {t("New task")}
                </button>
              </div>
            </div>

            <div className="proposal-grid">
              {filteredTasks.map((task) => {
                const proj = task.projectId ? projectsById[task.projectId] : null;
                const canManageTask = task.canManage !== false;
                const taskChecked = selectedTaskIds.has(task.id);
                return (
                  <article className={`proposal-card ${task.status === "completed" ? "approved" : ""} ${taskChecked ? "is-selected" : ""}`} key={task.id}>
                    <div className="proposal-topline" style={{ gap: 6, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {selectingTasks && (
                          <SelectBox checked={taskChecked} disabled={!canManageTask}
                            disabledHint={i18nT("Only the task creator or project owner can delete this")}
                            onToggle={() => setSelectedTaskIds((current) => toggleId(current, task.id))} />
                        )}
                        <span className={`type-pill ${task.status === "completed" ? "blue" : task.status === "cancelled" ? "orange" : "purple"}`}>
                          {(task.status || "open").toUpperCase()}
                        </span>
                        {proj && (
                          <span className="type-pill blue" title={i18nT("Project: {name}", { name: proj.name })}>
                            📁 {proj.name}
                          </span>
                        )}
                        {task.isShared && (
                          <span className="type-pill orange" title={t("Approved by meeting host and synced to you")}>
                            {t("SYNCED FROM HOST")}
                          </span>
                        )}
                      </div>
                      <span className="proposal-id">v{task.version || 1}</span>
                    </div>
                    <h3>{task.title}</h3>
                    <p className="proposal-detail">
                      {task.description || i18nT("Approved workspace deliverable.")}
                    </p>
                    <div className="evidence">
                      <FiClock />
                      <div>
                        <q>{t("Deadline:")} {task.deadline ? formatDate(task.deadline) : i18nT("No deadline specified")}</q>
                        <small>
                          {t("Assignee:")} {task.owner || i18nT("Unassigned")} {t("· Approved:")} {formatDate(task.createdAt || task.updatedAt)}
                        </small>
                      </div>
                    </div>
                    <div className="proposal-meta" style={{ flexWrap: "wrap", gap: 8 }}>
                      <span>{task.sourceMediaId ? i18nT("Source: Recording") : task.sourceRunId ? i18nT("Source: Transcript lab") : i18nT("Source: Manual")}</span>
                      {canManageTask && projects.length > 0 && (
                        <select
                          aria-label={t("Assign task project")}
                          value={task.projectId || ""}
                          onChange={(e) => handleAssignTaskProject(task, e.target.value)}
                          style={{
                            border: "1px solid #dfe4ed",
                            borderRadius: 5,
                            padding: "2px 6px",
                            fontSize: 10,
                            background: "#f8fafc",
                            color: "#334155",
                          }}
                        >
                          <option value="">{t("Personal (no project)")}</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="card-actions" style={{ flexWrap: "wrap" }}>
                      {task.sourceMediaId && (
                        <button className="cancel-button" onClick={() => navigate(`/media/${task.sourceMediaId}?tab=analysis`)}>
                          {t("Open recording")}
                        </button>
                      )}
                      <button className="cancel-button" onClick={() => selectView("Schedule")}>
                        {t("View on calendar")}
                      </button>
                      {canManageTask && task.status !== "cancelled" && (
                        <button className="cancel-button" onClick={() => handleToggleTaskStatus(task, "cancelled")}>
                          {t("Cancel")}
                        </button>
                      )}
                      {task.status !== "completed" ? (
                        <button className="approve-button" onClick={() => handleToggleTaskStatus(task, "completed")}>
                          {t("Mark done")}
                        </button>
                      ) : (
                        <button className="approve-button" onClick={() => handleToggleTaskStatus(task, "open")}>
                          {t("Reopen")}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {!filteredTasks.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiCheckCircle /></div>
                <h2>{t("No tasks or deadlines yet")}</h2>
                <p>{t("Approved AI suggestions and tasks you add show up here.")}</p>
                <div style={{ display: "inline-flex", gap: 10 }}>
                  <button className="new-meeting-button" onClick={() => selectView("Projects")}>
                    <FiFolder /> {t("Configure Project")}
                  </button>
                  <button className="new-meeting-button" onClick={() => openNewTaskModal()}>
                    <FiPlus /> {t("Create task manually")}
                  </button>
                </div>
              </section>
            )}
          </>
        ) : activeView === "Schedule" ? (
          <ScheduleCalendar
            events={[...scopedEvents, ...scheduledDrafts]}
            onApproveDraft={approveCalendarDraft}
            savingDraft={savingDraft}
            tasks={scopedTasks}
            projectsById={projectsById}
            query={query}
            onQueryChange={setQuery}
            onOpenNewEvent={openNewEventModal}
            onOpenNewTask={openNewTaskModal}
            onToggleEventStatus={handleToggleEventStatus}
            onToggleTaskStatus={handleToggleTaskStatus}
            onOpenRecording={(mediaId) => navigate(`/media/${mediaId}?tab=analysis`)}
          />
        ) : activeView === "Uploaded media" ? (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${hasBusyUploads ? "" : "offline"}`} />
                <div>
                  <strong>{hasBusyUploads ? i18nT("Processing media in background") : i18nT("Media pipeline idle")}</strong>
                  {hasBusyUploads && <span>{i18nT("Auto-refreshing status every 3 seconds")}</span>}
                </div>
              </div>
              <div className="status-metric"><span>{t("UPLOADS")}</span><strong>{scopedUploads.length}</strong></div>
              <div className="status-metric">
                <span>{t("AI ANALYZED")}</span>
                <strong>{scopedUploads.filter((u) => u.assistantStatus === "completed").length}</strong>
              </div>
              <button className="open-meeting" onClick={() => loadUploads(false)}><FiRefreshCw /> {t("Refresh")}</button>
            </section>

            <div className="content-toolbar">
              <div>
                <h2>{t("Meeting recordings")}</h2>
                <span className="section-count">{filteredUploads.length} {t("records")}</span>
              </div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search uploads or projects")} />
                </label>
                <SelectionToolbar
                  selecting={selecting} selectedCount={selectedIds.size} selectableCount={selectableCount} deleting={deleting}
                  onStart={() => setSelecting(true)} onCancel={exitSelecting} onDelete={deleteSelected}
                  onToggleAll={() => setSelectedIds((current) => toggleAll(current, filteredUploads))}
                  emptyHint={i18nT("You have no media you can delete")}
                />
                <button className={`view-toggle ${!isList ? "selected" : ""}`} aria-label={t("Grid view")} onClick={() => setIsList(false)}><FiGrid /></button>
                <button className={`view-toggle ${isList ? "selected" : ""}`} aria-label={t("List view")} onClick={() => setIsList(true)}><FiList /></button>
              </div>
            </div>

            <div className={`proposal-grid ${isList ? "list-view" : ""}`}>
              {filteredUploads.map((item) => {
                const proj = item.projectId ? projectsById[item.projectId] : null;
                const isHost = item.isHost !== false;
                const deletable = canDeleteMedia(item);
                const checked = selectedIds.has(item.id);
                return (
                  <article className={`proposal-card ${item.status === "ready" ? "approved" : ""} ${checked ? "is-selected" : ""}`} key={item.id}>
                    <div className="proposal-topline" style={{ gap: 6, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {selecting && (
                          <SelectBox checked={checked} disabled={!deletable} disabledHint={i18nT("Only the media owner/host can delete this")}
                            onToggle={() => setSelectedIds((current) => toggleId(current, item.id))} />
                        )}
                        <span className={`type-pill ${item.kind === "video" ? "purple" : "blue"}`}>
                          {(item.kind || "media").toUpperCase()}
                        </span>
                        {proj && (
                          <span className="type-pill orange">📁 {proj.name}</span>
                        )}
                        {!isHost && (
                          <span className="type-pill blue" title={i18nT("Host: {value}", { value: item.hostLabel || t("Meeting Host") })}>
                            {t("SHARED MEETING")}
                          </span>
                        )}
                      </div>
                      <StatusBadge status={item.status} size="xs" />
                    </div>
                    <h3>{item.title || i18nT("Untitled recording")}</h3>
                    <p className="proposal-detail">
                      {t("Duration:")} {formatClock(item.durationSec)} {t("· Size:")} {formatFileSize(item.sizeBytes)}
                      {item.segmentCount ? i18nT(" · {segmentCount} ASR segments", { segmentCount: item.segmentCount }) : ""}
                      {item.proposalCount ? i18nT(" · {proposalCount} proposals", { proposalCount: item.proposalCount }) : ""}
                    </p>
                    <div className="evidence">
                      <FiCalendar />
                      <div>
                        <q>
                          {item.status === "failed" && item.errorMessage
                            ? item.errorMessage
                            : item.assistantStatus === "completed"
                              ? i18nT("Gemini 3.5 Flash HIGH ready{value}.", { value: item.proposalCount ? ` · ${item.proposalCount} action proposals` : "" })
                              : item.assistantStatus === "failed"
                                ? i18nT("Gemini analysis failed; ASR transcript is preserved.")
                                : i18nT("Open the player to inspect the transcript or AI summary.")}
                        </q>
                        <small>
                          {t("Uploaded")} {formatDate(item.uploadedAt)}
                          {!isHost && item.hostLabel ? i18nT(" · Host: {resolveEmailLabel}", { resolveEmailLabel: resolveEmailLabel(item.hostLabel) }) : ""}
                        </small>
                      </div>
                    </div>
                    <div className="proposal-meta">
                      <span>{isHost ? i18nT("Role: Host (Can approve)") : i18nT("Role: Member (View & sync)")}</span>
                      <span>{t("AI:")} {item.assistantStatus === "completed" ? i18nT("Ready") : item.assistantStatus === "failed" ? i18nT("Error") : i18nT("Pending")}</span>
                    </div>
                    <div className="card-actions">
                      {isHost && item.status === "failed" && (
                        <button className="cancel-button" onClick={() => handleRetryUpload(item)}>
                          <FiRefreshCw /> {t("Retry")}
                        </button>
                      )}
                      <button className="approve-button" onClick={() => navigate(`/media/${item.id}`)}>
                        {t("Open player")}
                      </button>
                      <button className="approve-button" onClick={() => navigate(`/media/${item.id}?tab=analysis`)}>
                        {isHost ? i18nT("AI Analysis") : i18nT("View summary & tasks")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {!filteredUploads.length && (
              <section className="empty-state-panel">
                <h2>{query.trim() ? i18nT("No matching uploads") : i18nT("No uploaded media yet")}</h2>
                <p>
                  {query.trim()
                    ? i18nT("No uploaded recording matched \"{value}\".", { value: query.trim() })
                    : i18nT("Meeting recordings will appear here after a meeting ends.")}
                </p>
              </section>
            )}
          </>
        ) : (
          <>
            <section className="status-strip">
              <div className="status-intro">
                <span className={`live-pulse ${workspace?.currentMeeting ? "" : "offline"}`} />
                <div>
                  <strong>{workspace?.currentMeeting?.name || i18nT("No active meeting")}</strong>
                  
                </div>
              </div>
              <div className="status-metric"><span>{t("MEETINGS")}</span><strong>{scopedMeetings.length}</strong></div>
              <div className="status-metric"><span>{t("MAX CAPACITY")}</span><strong>{t("6 peers")}</strong></div>
              <button className="open-meeting" onClick={loadWorkspace}><FiRefreshCw /> {t("Refresh")}</button>
            </section>
            <div className="content-toolbar">
              <div><h2>{t("Your meetings")}</h2><span className="section-count">{filteredMeetings.length} {t("records")}</span></div>
              <div className="toolbar-controls">
                <label className="search-field">
                  <FiSearch />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search meetings or projects")} />
                </label>
                <SelectionToolbar
                  selecting={selectingMeetings} selectedCount={selectedMeetingIds.size}
                  selectableCount={selectableMeetingCount} deleting={deletingMeetings}
                  onStart={() => setSelectingMeetings(true)} onCancel={exitSelectingMeetings} onDelete={deleteSelectedMeetings}
                  onToggleAll={() => setSelectedMeetingIds((current) => toggleAll(current, meetingRows))}
                  emptyHint={i18nT("You don't host any meetings")}
                />
                <button className="cancel-button" onClick={() => setShowJoinMeeting(true)}>
                  {t("Join by ID")}
                </button>
                <button className="approve-button" onClick={() => openNewMeetingModal()}>
                  <FiPlus /> {t("New meeting")}
                </button>
              </div>
            </div>
            <div className={`proposal-grid ${isList ? "list-view" : ""}`}>
              {filteredMeetings.map((meeting) => {
                const count = Array.isArray(meeting.participants) && meeting.participants.length
                  ? meeting.participants.length
                  : 1;
                const proj = meeting.projectId ? projectsById[meeting.projectId] : null;
                const ownerLabel = resolveEmailLabel(meeting.owner?.emailId);
                const linkedRecording =
                  (meeting.latestMediaId && uploads.find((u) => u.id === meeting.latestMediaId)) ||
                  uploads.find((u) => u.meetId === meeting.meetId) ||
                  (meeting.latestMediaId ? { id: meeting.latestMediaId } : null);
                const meetingChecked = selectedMeetingIds.has(meeting.meetId);
                const meetingDeletable = String(meeting.owner?.emailId || "").toLowerCase() === myEmail;
                return (
                  <article className={`proposal-card ${meetingChecked ? "is-selected" : ""}`} key={meeting.meetId}>
                    <div className="proposal-topline" style={{ gap: 6, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {selectingMeetings && (
                          <SelectBox checked={meetingChecked} disabled={!meetingDeletable} disabledHint={i18nT("Only the host can delete this meeting")}
                            onToggle={() => setSelectedMeetingIds((current) => toggleId(current, meeting.meetId))} />
                        )}
                        <span className="type-pill purple">{meeting.name || i18nT("Meeting")}</span>
                        {proj && <span className="type-pill blue">📁 {proj.name}</span>}
                        {linkedRecording && <span className="type-pill orange">{t("🎥 RECORDED")}</span>}
                      </div>
                      <span className="proposal-id">{meeting.meetId}</span>
                    </div>
                    <h3>{meeting.owner?.emailId === workspace?.user?.emailId ? i18nT("Owned meeting (Host)") : i18nT("Shared / Joined meeting")}</h3>
                    <p className="proposal-detail">{t("Host:")} {ownerLabel}.</p>
                    <div className="evidence">
                      <FiCalendar />
                      <div>
                        <q>
                          {linkedRecording
                            ? i18nT("Recording & AI summary available — all participants can replay and view approved actions.")
                            : proj
                              ? i18nT("Linked to \"{name}\" — team roster & Gmail mapping auto-loaded for AI.", { name: proj.name })
                              : i18nT("WebRTC room with pre-join lobby and automatic post-meeting AI synthesis.")}
                        </q>
                        <small>{formatDate(meeting.createdAt)}</small>
                      </div>
                    </div>
                    <div className="proposal-meta">
                      <span><span className="avatar avatar-violet">{initials(ownerLabel)}</span>{ownerLabel}</span>
                      <span><FiUsers />{count} {t("/ 6 participants")}</span>
                    </div>
                    <div className="card-actions" style={{ flexWrap: "wrap" }}>
                      {linkedRecording && (
                        <button
                          className="approve-button"
                          style={{ background: "#059669" }}
                          onClick={() => navigate(`/media/${linkedRecording.id}?tab=analysis`)}
                        >
                          <FiFilm /> {t("Review recording & AI")}
                        </button>
                      )}
                      <button className="approve-button" onClick={() => navigate(`/meet/${meeting.meetId}`)}>{t("Join room")}</button>
                      <button className="cancel-button" onClick={() => { navigator.clipboard?.writeText(meeting.meetId); notify(t("Copied meeting ID.")); }}>{t("Copy ID")}</button>
                    </div>
                  </article>
                );
              })}
            </div>
            {!filteredMeetings.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiFileText /></div>
                <h2>{t("No meetings found")}</h2>
                <p>{t("Create a meeting or join one by ID.")}</p>
                <button className="new-meeting-button" onClick={() => openNewMeetingModal()}><FiPlus /> {t("Create meeting")}</button>
              </section>
            )}
          </>
        )}
        </div>
      </main>

      {(showNewTask || closingModal === "task") && (
        <div className={`workspace-modal-backdrop ${closingModal === "task" ? "is-closing" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && closeWorkspaceModal("task", setShowNewTask)}>
          <form className="meeting-modal" onSubmit={handleCreateManualTask}>
            <button type="button" className="modal-close" onClick={() => closeWorkspaceModal("task", setShowNewTask)}><FiX /></button>
            <div className="modal-icon"><FiCheckCircle /></div>
            <h2>{t("Add task")}</h2>
            {projects.length > 0 && (
              <label>
                {t("Project")}
                <select value={modalProjectId} onChange={(e) => { setModalProjectId(e.target.value); setTaskOwner(""); }}>
                  <option value="">{t("Personal (no project)")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label>{t("Task title *")}<input required autoFocus value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder={t("e.g. Prepare the demo slides")} /></label>
            <label>
              {t("Assignee")}
              <select value={taskOwner} onChange={(e) => setTaskOwner(e.target.value)}>
                <option value="">{t("Unassigned")}</option>
                {assigneeOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </label>
            <label>{t("Deadline (optional)")}<input type="datetime-local" value={taskDeadlineLocal} onChange={(e) => setTaskDeadlineLocal(e.target.value)} /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => closeWorkspaceModal("task", setShowNewTask)}>{t("Cancel")}</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? i18nT("Saving...") : i18nT("Save task")}</button>
            </div>
          </form>
        </div>
      )}

      {(showNewEvent || closingModal === "event") && (
        <div className={`workspace-modal-backdrop ${closingModal === "event" ? "is-closing" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && closeWorkspaceModal("event", setShowNewEvent)}>
          <form className="meeting-modal" onSubmit={handleCreateManualEvent}>
            <button type="button" className="modal-close" onClick={() => closeWorkspaceModal("event", setShowNewEvent)}><FiX /></button>
            <div className="modal-icon"><FiCalendar /></div>
            <h2>{t("New event")}</h2>
            {projects.length > 0 && (
              <label>
                {t("Project")}
                <select
                  value={modalProjectId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setModalProjectId(pid);
                    if (pid && projectsById[pid] && !eventParticipants.trim()) {
                      const names = (projectsById[pid].members || [])
                        .map((m) => (m.email ? `${m.name} <${m.email}>` : m.name))
                        .filter(Boolean);
                      setEventParticipants(names.join(", "));
                    }
                  }}
                >
                  <option value="">{t("Personal (no project)")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label>{t("Event title *")}<input required autoFocus value={eventTitle} onChange={(e) => setEventTitle(e.target.value)} placeholder={t("e.g. Team review")} /></label>
            <label>{t("Start time *")}<input required type="datetime-local" value={eventStartLocal} onChange={(e) => setEventStartLocal(e.target.value)} /></label>
            <label>{t("End time *")}<input required type="datetime-local" value={eventEndLocal} onChange={(e) => setEventEndLocal(e.target.value)} /></label>
            <label>{t("Participants (comma-separated)")}<input value={eventParticipants} onChange={(e) => setEventParticipants(e.target.value)} placeholder={t("e.g. Tri, Quan, Minh")} /></label>
            <label>{t("Location / Meeting link")}<input value={eventLocation} onChange={(e) => setEventLocation(e.target.value)} placeholder={t("e.g. Connect Room")} /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => closeWorkspaceModal("event", setShowNewEvent)}>{t("Cancel")}</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? i18nT("Scheduling...") : i18nT("Schedule event")}</button>
            </div>
          </form>
        </div>
      )}

      {(showNewMeeting || closingModal === "meeting") && (
        <div className={`workspace-modal-backdrop ${closingModal === "meeting" ? "is-closing" : ""}`} onMouseDown={(event) => event.target === event.currentTarget && closeWorkspaceModal("meeting", setShowNewMeeting)}>
          <form className="meeting-modal" onSubmit={createMeeting}>
            <button type="button" className="modal-close" onClick={() => closeWorkspaceModal("meeting", setShowNewMeeting)}><FiX /></button>
            <div className="modal-icon"><FiUsers /></div>
            <h2>{t("Create a meeting")}</h2>
            {projects.length > 0 && (
              <label>
                {t("Project")}
                <select value={modalProjectId} onChange={(e) => setModalProjectId(e.target.value)}>
                  <option value="">{t("Standalone meeting (no project)")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>{t("Meeting name *")}<input required autoFocus value={meetingName} onChange={(event) => setMeetingName(event.target.value)} placeholder={t("e.g. Weekly sync")} /></label>
            <label>
              {t("Purpose (optional)")}
              <textarea
                rows={2}
                maxLength={1000}
                value={meetingPurpose}
                onChange={(event) => setMeetingPurpose(event.target.value)}
                placeholder={t("e.g. Review last week's progress and agree on next steps")}
              />
            </label>
            <label>
              {t("Agenda")}
              <textarea rows={3} maxLength={2160} value={meetingAgenda} onChange={(event) => setMeetingAgenda(event.target.value)}
                placeholder={t("One discussion topic per line")} />
            </label>
            <button type="button" className="filter-button" disabled={Boolean(meetingAgenda.trim())}
              onClick={() => {
                const goal = meetingPurpose.trim() || meetingName.trim();
                const open = tasks.filter((task) => modalProjectId && task.projectId === modalProjectId && task.status === "open");
                setMeetingAgenda([
                  goal && t("Discuss {goal}", { goal }),
                  ...open.slice(0, 3).map(({ title }) => t("Review: {title}", { title })),
                  t("Confirm decisions, owners, and next steps"),
                ].filter(Boolean).join("\n"));
              }}>{t("Suggest an agenda")}</button>
            <label>{t("Planned duration (minutes)")}<input type="number" min="5" max="480" step="1"
              value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} /></label>
            <label>{t("Max. open microphones")}<input type="number" min="1" step="1" value={micCapacity} onChange={e=>setMicCapacity(e.target.value)} placeholder={t("Server default")} /></label>
            <label>{t("Meeting password *")}<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t("Exactly 6 characters")} /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => closeWorkspaceModal("meeting", setShowNewMeeting)}>{t("Cancel")}</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? i18nT("Creating...") : i18nT("Create meeting")} <FiChevronRight /></button>
            </div>
          </form>
        </div>
      )}

      {(showJoinMeeting || closingModal === "join") && (
        <div className={`workspace-modal-backdrop ${closingModal === "join" ? "is-closing" : ""}`} onMouseDown={(event) => event.target === event.currentTarget && closeWorkspaceModal("join", setShowJoinMeeting)}>
          <form className="meeting-modal" onSubmit={joinMeeting}>
            <button type="button" className="modal-close" onClick={() => closeWorkspaceModal("join", setShowJoinMeeting)}><FiX /></button>
            <div className="modal-icon"><FiChevronRight /></div>
            <h2>{t("Join a meeting")}</h2>
            <label>{t("Meeting ID")}<input required autoFocus value={meetingId} onChange={(event) => setMeetingId(event.target.value)} placeholder={t("Meeting ID")} /></label>
            <label>{t("Meeting password")}<input required minLength="6" maxLength="6" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t("Exactly 6 characters")} /></label>
            <div className="modal-actions">
              <button type="button" className="cancel-button" onClick={() => closeWorkspaceModal("join", setShowJoinMeeting)}>{t("Cancel")}</button>
              <button className="approve-button" disabled={saving} type="submit">{saving ? i18nT("Joining...") : i18nT("Join meeting")} <FiChevronRight /></button>
            </div>
          </form>
        </div>
      )}

      {toast && <div className="workspace-toast">{toast}</div>}
      <ChatDrawer onExpand={() => selectView("Messages")} />
    </div>
    </CommsProvider>
  );
}

export default Workspace;
