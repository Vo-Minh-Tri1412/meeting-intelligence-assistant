import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { gsap } from "gsap";
import {
  FiCalendar, FiCheckCircle, FiChevronRight, FiCpu,
  FiFileText, FiFolder, FiList, FiPlus,
  FiRefreshCw, FiSearch, FiTrash2, FiUser, FiUsers, FiX,
} from "react-icons/fi";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  createMeetApiCall, joinMeetApiCall, workspaceApiCall,
  trashMeetingsApiCall, restoreMeetingsApiCall,
} from "../../service/apiCalls";
import { trashLabel } from "../../service/trashLabel";
import { showUndo } from "../../service/undoBus";
import { SelectBox, SelectionToolbar } from "./SelectionControls";
import { pruneSelection, selectableIds, toggleAll, toggleId } from "./selection";
import {
  actionsError, applyProposal, getActionsState, localInputToIsoWithOffset,
  updateEventItem, updateTaskItem,
  trashTasks, restoreTasks,
} from "../../service/actionsApi";
import { listProjects } from "../../service/projectsApi";
import { decideLiveProposal, listCalendarDrafts } from "../../service/liveApi";
import { applyPayloadFromCard, isLiveApprovalConflict } from "../meeting/live/liveState.js";
import { formatDirectoryName } from "../../lib/memberDirectory";
import { useAuth } from "../conextAPI/authContext";
import "./Workspace.css";
import AccountMenu from "../shell/AccountMenu";
import { useI18n } from "../../i18n/I18nProvider";
import TranscriptLabPanel from "./TranscriptLabPanel";
import ProjectsPanel from "./ProjectsPanel";
import ScheduleCalendar from "./ScheduleCalendar";
import ProjectScopeDropdown from "./ProjectScopeDropdown";
import AssigneePicker from "./AssigneePicker";
import { assignedByName, assigneeNames, taskBucket } from "./taskBuckets";
import { PROFILE_EVENT } from "../../lib/avatarImage";
import UserAvatar from "../shell/UserAvatar";
import useSlidingPill from "./useSlidingPill";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { tn } from "../../i18n/I18nProvider";
import { CommsProvider } from "../comms/CommsProvider";
import HeaderComms from "../comms/HeaderComms";
import ChatDrawer from "../comms/ChatDrawer";
import MessagesPage from "../comms/MessagesPage";
import NotificationsPage from "../comms/NotificationsPage";
import "../comms/comms.css";

const formatMeetingTime = (value) => {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" })
    : i18nT("No date set");
};


const VIEW_MAP = {
  projects: "Projects",
  tasks: "Tasks",
  schedule: "Tasks", // old Schedule links open Tasks in calendar mode
  lab: "Transcript lab",
  meetings: "Meetings",
  messages: "Messages",
  notifications: "Notifications",
};

const VIEW_TO_PARAM = {
  Messages: "messages",
  Notifications: "notifications",
  Projects: "projects",
  Tasks: "tasks",
  "Transcript lab": "lab",
  Meetings: "meetings",
};

function Workspace() {
  const { loggedIn, logoutHandle } = useAuth();
  const { t, tServer } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = VIEW_MAP[searchParams.get("view")] || "Tasks";
  const [activeView, setActiveView] = useState(initialView);
  // Tasks: "list" (default, add tasks) or "calendar" (events + tasks with a deadline).
  const [taskMode, setTaskMode] = useState(searchParams.get("view") === "schedule" ? "calendar" : "list");
  const [workspace, setWorkspace] = useState(null);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState(
    () => window.localStorage.getItem("mia_selected_project_id") || "",
  );
  const [selectingMeetings, setSelectingMeetings] = useState(false);
  const [selectedMeetingIds, setSelectedMeetingIds] = useState(() => new Set());
  const [deletingMeetings, setDeletingMeetings] = useState(false);
  const [selectingTasks, setSelectingTasks] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState(() => new Set());
  const [deletingTasks, setDeletingTasks] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [taskTab, setTaskTab] = useState("todo"); // list mode: "todo" | "assigned" | "done"
  // Rows playing the flash → slide-right → fade exit before their status flips.
  const [leavingTaskIds, setLeavingTaskIds] = useState(() => new Set());
  const leavingTaskRef = useRef(new Set());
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
  const [taskAssignees, setTaskAssignees] = useState([]); // "Name <email>" values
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

  // List/Calendar and To-do/Completed switches: the active highlight slides between buttons.
  const modeSwitchRef = useSlidingPill([activeView, taskMode]);
  const taskTabsRef = useSlidingPill([activeView, taskMode, taskTab]);

  // Profile card / sidebar rename: apply the signed-in user's new name, avatar and colour here too.
  useEffect(() => {
    const onProfile = (event) => {
      const patch = event.detail || {};
      setWorkspace((prev) => {
        if (!prev?.user) return prev;
        const email = String(prev.user.emailId || "").toLowerCase();
        const user = { ...prev.user };
        const entry = { ...(prev.memberDirectory?.[email] || { email, aliases: "", role: "" }) };
        if ("displayName" in patch && patch.displayName) { user.displayName = patch.displayName; entry.name = patch.displayName; }
        if ("avatarVersion" in patch) { user.avatarVersion = patch.avatarVersion; entry.avatarVersion = patch.avatarVersion; }
        if ("profileColor" in patch) { user.profileColor = patch.profileColor; entry.profileColor = patch.profileColor; }
        return { ...prev, user, memberDirectory: { ...(prev.memberDirectory || {}), [email]: entry } };
      });
    };
    window.addEventListener(PROFILE_EVENT, onProfile);
    return () => window.removeEventListener(PROFILE_EVENT, onProfile);
  }, []);

  // Sidebar nav: a single highlight pill sits behind the active item and slides to the new one.
  const navRef = useRef(null);
  const navIndicatorRef = useRef(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const pill = navIndicatorRef.current;
    if (!nav || !pill) return undefined;
    const place = () => {
      const active = nav.querySelector("button.active");
      if (!active) { pill.style.opacity = "0"; return; }
      pill.style.opacity = "1";
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.transform = `translateY(${active.offsetTop}px)`;
    };
    place();
    // First placement jumps into position; later changes slide.
    const enable = requestAnimationFrame(() => nav.classList.add("nav-ready"));
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    return () => { cancelAnimationFrame(enable); observer.disconnect(); };
  }, [activeView]);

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

      // Sidebar nav items animate in CSS (label grows, highlight slides), so they are not listed here.
      gsap.utils.toArray(".proposal-card, .status-strip, .new-meeting-button, .view-toggle, .icon-button")
        .forEach((element) => {
          const target = element;
          const lift = target.classList.contains("proposal-card") ? -5 : 0;
          const hoverScale = target.classList.contains("proposal-card") ? 1.01 : 1;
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
    const param = searchParams.get("view");
    const requested = VIEW_MAP[param];
    if (requested && requested !== activeView) {
      setActiveView(requested);
    }
    if (param === "schedule") setTaskMode("calendar");
  }, [searchParams, activeView]);

  const selectView = (label) => {
    setActiveView(label);
    const param = label === "Tasks" && taskMode === "calendar" ? "schedule" : VIEW_TO_PARAM[label];
    setSearchParams(param ? { view: param } : {}, { replace: true });
  };

  const showTaskMode = (mode) => {
    setActiveView("Tasks");
    setTaskMode(mode);
    setSearchParams({ view: mode === "calendar" ? "schedule" : "tasks" }, { replace: true });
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

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [response, actionState, projectItems] = await Promise.all([
        workspaceApiCall(),
        getActionsState().catch(() => ({ tasks: [], events: [], transcriptRuns: [], projects: [] })),
        listProjects().catch(() => null),
      ]);
      const wsData = response.data;
      setWorkspace(wsData);
      setTasks(actionState.tasks || []);
      setEvents(actionState.events || []);
      setTranscriptRuns(actionState.transcriptRuns || []);
      const mergedProjects = projectItems || actionState.projects || wsData?.projects || [];
      setProjects(mergedProjects);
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

  // Periodic live sync so non-host members automatically receive host-approved tasks and events
  useEffect(() => {
    if (!loggedIn) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        loadActions();
        // Pick up other people's renamed display names (meeting hosts, member labels).
        workspaceApiCall()
          .then(({ data }) => {
            if (!data?.memberDirectory) return;
            setWorkspace((prev) => (prev ? { ...prev, memberDirectory: data.memberDirectory } : prev));
          })
          .catch(() => {});
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loggedIn, loadActions]);

  const projectsById = useMemo(() => {
    const map = {};
    for (const p of projects) map[p.id] = p;
    return map;
  }, [projects]);

  const activeProject = selectedProjectId ? projectsById[selectedProjectId] || null : null;
  const memberDirectory = workspace?.memberDirectory || {};

  const resolveEmailLabel = useCallback(
    (email) => formatDirectoryName(memberDirectory, email),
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
    if (!loggedIn || activeView !== "Tasks" || taskMode !== "calendar") return undefined;
    let stale = false;
    const refresh = () => listCalendarDrafts().then((drafts) => {
      if (!stale) setCalendarDrafts(drafts);
    }).catch(() => {});
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => { stale = true; window.clearInterval(timer); };
  }, [activeView, taskMode, loggedIn]);

  const scheduledDrafts = useMemo(() => calendarDrafts
    .filter((draft) => !draft.needsRecheck && (!selectedProjectId || draft.projectId === selectedProjectId)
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
      if (isLiveApprovalConflict(error)) {
        await listCalendarDrafts().then(setCalendarDrafts).catch(() => {});
      }
      setError(actionsError(error));
    } finally {
      await loadActions();
      setSavingDraft(null);
    }
  }
  const scopedMeetings = useMemo(
    () => (selectedProjectId ? meetings.filter((m) => m.projectId === selectedProjectId) : meetings),
    [meetings, selectedProjectId],
  );
  const scopedRuns = useMemo(
    () => (selectedProjectId ? transcriptRuns.filter((r) => r.projectId === selectedProjectId) : transcriptRuns),
    [transcriptRuns, selectedProjectId],
  );

  const openTasksCount = scopedTasks.filter((t) => t.status === "open").length;

  const filteredMeetings = useMemo(() => scopedMeetings.filter((meeting) => {
    const projName = meeting.projectId ? projectsById[meeting.projectId]?.name || "" : "";
    return `${meeting.name || ""} ${meeting.meetId || ""} ${meeting.owner?.emailId || ""} ${projName}`
      .toLowerCase().includes(query.toLowerCase());
  }), [scopedMeetings, projectsById, query]);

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
  const deleteSelectedMeetings = () => deleteMeetings([...selectedMeetingIds]);
  const deleteMeetings = async (ids) => {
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
      setSelectedMeetingIds((current) => new Set([...current].filter((id) => !ids.includes(id))));
      if (selectingMeetings) exitSelectingMeetings();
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

  // List mode splits tasks into "To-do" (anything not completed) and "Completed".
  // To-do: yours / given to you / unassigned. Assigned: you gave it to other people. Completed: done.
  const todoTasks = useMemo(() => filteredTasks.filter((task) => taskBucket(task, myEmail) === "todo"), [filteredTasks, myEmail]);
  const assignedTasks = useMemo(() => filteredTasks.filter((task) => taskBucket(task, myEmail) === "assigned"),
    [filteredTasks, myEmail]);
  const doneTasks = useMemo(() => filteredTasks
    .filter((task) => task.status === "completed")
    .sort((a, b) => String(b.completedAt || b.updatedAt || "").localeCompare(String(a.completedAt || a.updatedAt || ""))),
  [filteredTasks]);
  const visibleTasks = taskTab === "done" ? doneTasks : taskTab === "assigned" ? assignedTasks : todoTasks;

  // Tasks: delete is allowed for the task owner or the project owner (server flag canManage).
  const taskRows = useMemo(() => visibleTasks.map((task) => ({ id: task.id, isHost: task.canManage !== false })),
    [visibleTasks]);
  useEffect(() => {
    setSelectedTaskIds((current) => (current.size ? pruneSelection(current, taskRows) : current));
  }, [taskRows]);
  const exitSelectingTasks = () => { setSelectingTasks(false); setSelectedTaskIds(new Set()); };
  const deleteSelectedTasks = () => deleteTasks([...selectedTaskIds]);
  const deleteTasks = async (ids) => {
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
      setSelectedTaskIds((current) => new Set([...current].filter((id) => !ids.includes(id))));
      if (selectingTasks) exitSelectingTasks();
    } catch (requestError) {
      setError(actionsError(requestError));
    } finally {
      setDeletingTasks(false);
    }
  };
  const selectableTaskCount = selectableIds(taskRows).length;

  // A task can only be assigned to members of its project; a personal task is always yours.
  const assigneeOptions = useMemo(() => {
    const me = String(workspace?.user?.emailId || "").toLowerCase();
    const proj = modalProjectId ? projectsById[modalProjectId] : null;
    const people = proj
      ? (proj.members || []).filter((m) => m.email)
      : (me ? [{
        name: workspace?.user?.displayName || me.split("@")[0], email: me,
        avatarVersion: workspace?.user?.avatarVersion, profileColor: workspace?.user?.profileColor,
      }] : []);
    return people.map((m) => ({
      value: `${m.name} <${m.email}>`,
      name: m.name,
      email: String(m.email).toLowerCase(),
      isMe: String(m.email).toLowerCase() === me,
      avatarVersion: m.avatarVersion || null,
      profileColor: m.profileColor || null,
    }));
  }, [modalProjectId, projectsById, workspace?.user]);

  const openNewTaskModal = (prefillDateKey = "") => {
    setModalProjectId(selectedProjectId || "");
    setTaskAssignees([]);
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

  // Round check button: play the exit animation first, then move the task to the other tab.
  const startTaskExit = (task) => {
    if (leavingTaskRef.current.has(task.id)) return;
    leavingTaskRef.current.add(task.id);
    setLeavingTaskIds(new Set(leavingTaskRef.current));
    // Fallback in case animationend never fires (e.g. the row is unmounted mid-animation).
    window.setTimeout(() => finishTaskExit(task), 1600);
  };
  const finishTaskExit = async (task) => {
    if (!leavingTaskRef.current.has(task.id)) return;
    leavingTaskRef.current.delete(task.id);
    setLeavingTaskIds(new Set(leavingTaskRef.current));
    const nextStatus = task.status === "completed" ? "open" : "completed";
    const now = new Date().toISOString();
    setTasks((list) => list.map((row) => (row.id === task.id
      ? { ...row, status: nextStatus, completedAt: nextStatus === "completed" ? now : null, updatedAt: now }
      : row)));
    setError("");
    try {
      await updateTaskItem(task.id, { status: nextStatus });
      await loadActions();
    } catch (err) {
      setError(actionsError(err));
      await loadActions().catch(() => {});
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
        // Personal task → you; project task → the chosen members (none = unassigned, whole project sees it).
        owner: modalProjectId
          ? (taskAssignees.join(", ") || null)
          : (assigneeOptions.find((p) => p.isMe)?.value || null),
        deadline: localInputToIsoWithOffset(taskDeadlineLocal),
      });
      const hasDeadline = Boolean(taskDeadlineLocal);
      setTaskTitle("");
      setTaskAssignees([]);
      setTaskDeadlineLocal("");
      setShowNewTask(false);
      await loadActions();
      notify(hasDeadline ? t("Task added to your tasks and calendar.") : t("Task added (no deadline)."));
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


  const taskModeSwitch = (
    <div className="task-mode-switch" role="group" aria-label={t("Task view")} ref={modeSwitchRef}>
      <span className="seg-pill" aria-hidden="true" />
      <button type="button" aria-pressed={taskMode === "list"} className={taskMode === "list" ? "active" : ""}
        onClick={() => showTaskMode("list")}>
        <FiList /> {t("List")}
      </button>
      <button type="button" aria-pressed={taskMode === "calendar"} className={taskMode === "calendar" ? "active" : ""}
        onClick={() => showTaskMode("calendar")}>
        <FiCalendar /> {t("Calendar")}
      </button>
    </div>
  );

  return (
    <CommsProvider me={workspace?.user?.emailId || ""} onProjectsChanged={loadWorkspace}>
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand">
          {/* Same "M" mark as the sign-in page. */}
          <div className="brand-mark-m" aria-hidden="true">M</div>
          <strong className="workspace-brand-name">Meeting Intelligence</strong>
        </div>

        <div className="workspace-project">
          <div>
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
            <ProjectScopeDropdown
              projects={projects}
              value={selectedProjectId}
              onChange={handleSelectProject}
              allLabel={t("All projects (")}
              ariaLabel={t("Workspace project filter")}
            />
          </div>
        </div>

        <nav className="workspace-nav" aria-label={t("Workspace views")} ref={navRef}>
          <span className="nav-indicator" aria-hidden="true" ref={navIndicatorRef} />
          {[
            ["Projects", FiFolder, projects.length],
            ["Tasks", FiCheckCircle, openTasksCount],
            ["Transcript lab", FiCpu, scopedRuns.length],
            ["Meetings", FiFileText, scopedMeetings.length],
          ].map(([label, Icon, count]) => (
            <button
              key={label}
              className={activeView === label ? "active" : ""}
              aria-current={activeView === label ? "page" : undefined}
              onClick={() => selectView(label)}
            >
              <span className="nav-label"><Icon /><span>{t(label)}</span></span>
              {count ? <b>{count}</b> : null}
            </button>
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
        ) : activeView === "Tasks" && taskMode === "calendar" ? (
          <>
            {taskModeSwitch}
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
            />
          </>
        ) : activeView === "Tasks" ? (
          <>
            {taskModeSwitch}
            <div className="content-toolbar">
              <div className="task-tabs" role="tablist" aria-label={t("Task status")} ref={taskTabsRef}>
                <span className="seg-pill" aria-hidden="true" />
                <button type="button" role="tab" aria-selected={taskTab === "todo"}
                  className={taskTab === "todo" ? "active" : ""} onClick={() => setTaskTab("todo")}>
                  {t("To-do")} <span className="task-tab-count">{todoTasks.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={taskTab === "assigned"}
                  className={taskTab === "assigned" ? "active" : ""} onClick={() => setTaskTab("assigned")}>
                  {t("Assigned")} <span className="task-tab-count">{assignedTasks.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={taskTab === "done"}
                  className={taskTab === "done" ? "active" : ""} onClick={() => setTaskTab("done")}>
                  {t("Completed")} <span className="task-tab-count">{doneTasks.length}</span>
                </button>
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

            <ul className="task-rows" key={taskTab}>
              {visibleTasks.map((task) => {
                const canManageTask = task.canManage !== false;
                const taskChecked = selectedTaskIds.has(task.id);
                const isDone = task.status === "completed";
                const leaving = leavingTaskIds.has(task.id);
                return (
                  <li key={task.id}
                    className={`task-row-wrap ${leaving ? "is-leaving" : ""}`}
                    onAnimationEnd={(e) => { if (e.animationName === "task-row-collapse") finishTaskExit(task); }}>
                    <div className="task-row-clip">
                    <div className={`task-row ${isDone ? "is-done" : ""} ${taskChecked ? "is-selected" : ""}`}>
                      {selectingTasks && (
                        <SelectBox checked={taskChecked} disabled={!canManageTask}
                          disabledHint={i18nT("Only the task creator or project owner can delete this")}
                          onToggle={() => setSelectedTaskIds((current) => toggleId(current, task.id))} />
                      )}
                      <button type="button" className="task-check" disabled={leaving}
                        onClick={() => startTaskExit(task)}
                        aria-label={isDone ? t("Mark as not done") : t("Mark as done")}
                        title={isDone ? t("Mark as not done") : t("Mark as done")}>
                        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
                      </button>
                      <div className="task-row-main">
                        <strong className="task-row-title">{task.title}</strong>
                        <span className="task-row-dates">
                          {isDone ? (
                            <span>{t("Completed:")} {formatMeetingTime(task.completedAt || task.updatedAt)}</span>
                          ) : (
                            <>
                              <span>{t("Created:")} {formatMeetingTime(task.createdAt)}</span>
                              <span className={task.deadline && new Date(task.deadline) < new Date() ? "is-overdue" : ""}>
                                {t("Due:")} {task.deadline ? formatMeetingTime(task.deadline) : i18nT("No deadline")}
                              </span>
                              {taskTab === "assigned" && (
                                <span className="task-row-person">
                                  <FiUsers aria-hidden="true" /> {t("Assigned to:")} <b>{assigneeNames(task, memberDirectory)}</b>
                                </span>
                              )}
                              {taskTab === "todo" && assignedByName(task, myEmail, memberDirectory) && (
                                <span className="task-row-person">
                                  <FiUser aria-hidden="true" /> {t("Assigned by:")} <b>{assignedByName(task, myEmail, memberDirectory)}</b>
                                </span>
                              )}
                            </>
                          )}
                        </span>
                      </div>
                      {!selectingTasks && canManageTask && (
                        <button type="button" className="card-delete-button task-row-delete" disabled={deletingTasks || leaving}
                          onClick={() => deleteTasks([task.id])} title={t("Delete task (can be undone for a few seconds)")}
                          aria-label={t("Delete task")}>
                          <FiTrash2 />
                        </button>
                      )}
                    </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {!visibleTasks.length && (
              <section className="empty-state-panel">
                <div className="empty-icon"><FiCheckCircle /></div>
                {taskTab === "done" ? (
                  <>
                    <h2>{t("No completed tasks yet")}</h2>
                    <p>{t("Tick the circle next to a task to move it here.")}</p>
                  </>
                ) : taskTab === "assigned" ? (
                  <>
                    <h2>{t("You haven't assigned any tasks")}</h2>
                    <p>{t("Tasks you give to other project members show up here.")}</p>
                  </>
                ) : (
                  <>
                    <h2>{t("Nothing to do")}</h2>
                    <p>{t("Approved AI suggestions and tasks you add show up here.")}</p>
                    <div style={{ display: "inline-flex", gap: 10 }}>
                      <button className="new-meeting-button" onClick={() => selectView("Projects")}>
                        <FiFolder /> {t("Configure Project")}
                      </button>
                      <button className="new-meeting-button" onClick={() => openNewTaskModal()}>
                        <FiPlus /> {t("Create task manually")}
                      </button>
                    </div>
                  </>
                )}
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
            <div className="proposal-grid">
              {filteredMeetings.map((meeting) => {
                const count = Array.isArray(meeting.participants) && meeting.participants.length
                  ? meeting.participants.length
                  : 1;
                const proj = meeting.projectId ? projectsById[meeting.projectId] : null;
                const ownerLabel = resolveEmailLabel(meeting.owner?.emailId);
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
                        {proj && <span className="meeting-project-tag" title={i18nT("Project: {name}", { name: proj.name })}>{proj.name}</span>}
                        {meetingDeletable && <span className="type-pill purple">{t("OWNER")}</span>}
                      </div>
                      {!selectingMeetings && meetingDeletable && (
                        <button type="button" className="card-delete-button" disabled={deletingMeetings}
                          onClick={() => deleteMeetings([meeting.meetId])} title={t("Delete meeting (can be undone for a few seconds)")}
                          aria-label={t("Delete meeting")}>
                          <FiTrash2 />
                        </button>
                      )}
                    </div>
                    <h3 className="meeting-card-title">{meeting.name || i18nT("Meeting")}</h3>
                    <p className="proposal-detail">{t("Host:")} {ownerLabel}</p>
                    <p className="meeting-card-date"><FiCalendar /> {formatMeetingTime(meeting.createdAt)}</p>
                    <div className="proposal-meta">
                      <span className="meeting-host">
                        <UserAvatar email={meeting.owner?.emailId} name={ownerLabel} size={22}
                          avatarVersion={memberDirectory[String(meeting.owner?.emailId || "").toLowerCase()]?.avatarVersion}
                          profileColor={memberDirectory[String(meeting.owner?.emailId || "").toLowerCase()]?.profileColor} />
                        {ownerLabel}
                      </span>
                      <span><FiUsers />{count} {t("/ 6 participants")}</span>
                    </div>
                    <div className="card-actions" style={{ flexWrap: "wrap" }}>
                      {meeting.ended && <span className="meeting-ended-tag">{t("ENDED")}</span>}
                      <button className="approve-button" onClick={() => navigate(`/meet/${meeting.meetId}`)}>
                        {meeting.ended ? t("View results") : t("Join room")}
                      </button>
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
                <select value={modalProjectId} onChange={(e) => { setModalProjectId(e.target.value); setTaskAssignees([]); }}>
                  <option value="">{t("Personal (no project)")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label>{t("Task title *")}<input required autoFocus value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder={t("e.g. Prepare the demo slides")} /></label>
            <AssigneePicker personal={!modalProjectId} people={assigneeOptions}
              selected={taskAssignees} onChange={setTaskAssignees} />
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
