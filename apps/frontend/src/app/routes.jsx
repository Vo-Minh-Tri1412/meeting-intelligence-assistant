import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import LoginScreen from "../components/authentication/LoginScreen";
import SignupScreen from "../components/authentication/SignupScreen";
import Workspace from "../components/workspace/Workspace";
import MeetingRoom from "../components/meeting/MeetingRoom";
import { NotFound } from "../NotFound";
import UndoToast from "../components/common/UndoToast";
import { t } from "../i18n/I18nProvider";
import "./callDock.css";

/**
 * Application routes (real backend-connected pages only):
 *   /                    -> /workspace
 *   /workspace           -> Meeting workspace (projects, tasks, schedule, meetings)
 *   /meet/:meetingId     -> Up to 6-participant WebRTC mesh meeting room
 *   /login, /signup      -> Account authentication
 */
export default function AppRoutes() {
  const location = useLocation();
  const navigate = useNavigate();
  const routeMeetingId = decodeURIComponent(location.pathname.match(/^\/meet\/([^/]+)\/?$/)?.[1] || "") || null;
  const [dockedCallId, setDockedCallId] = useState(null);
  const activeCallId = routeMeetingId || dockedCallId;
  const callIsDocked = Boolean(dockedCallId && !routeMeetingId);

  useEffect(() => {
    if (routeMeetingId) setDockedCallId(null);
    if (location.pathname === "/login" || location.pathname === "/signup") setDockedCallId(null);
  }, [routeMeetingId, location.pathname]);

  const browseWorkspace = useCallback((meetingId, taskId) => {
    setDockedCallId(meetingId);
    if (taskId) navigate("/workspace?" + new URLSearchParams({ view: "tasks", task: taskId }));
    else navigate("/workspace?view=meetings");
  }, [navigate]);
  const restoreCall = useCallback(() => {
    if (!dockedCallId) return;
    navigate(`/meet/${encodeURIComponent(dockedCallId)}`);
  }, [dockedCallId, navigate]);
  const handleCallExit = useCallback(() => setDockedCallId(null), []);

  // Opacity-only page fade: a transform here would break position:fixed modals inside pages.
  return (
    <>
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={location.pathname}
        className="h-full bg-slate-950"
        initial={{ opacity: 0.92 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0.96 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        style={{ backgroundColor: "#020817" }}
      >
    <Routes location={location}>
      <Route path="/" element={<Navigate to="/workspace" replace />} />
      <Route path="/projects" element={<Navigate to="/workspace?view=projects" replace />} />
      <Route path="/calendar" element={<Navigate to="/workspace?view=schedule" replace />} />
      <Route path="/tasks" element={<Navigate to="/workspace?view=tasks" replace />} />
      <Route path="/lab" element={<Navigate to="/workspace?view=tasks" replace />} />

      <Route path="/meet/:meetingId" element={null} />

      <Route path="/login" element={<div className="App h-full overflow-auto"><LoginScreen /></div>} />
      <Route path="/signup" element={<div className="App h-full overflow-auto"><SignupScreen /></div>} />
      <Route path="/workspace" element={<div className="h-full overflow-hidden"><Workspace /></div>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
      </motion.div>
    </AnimatePresence>
    {activeCallId && (
      <div className={`meeting-call-host${callIsDocked ? " is-docked" : ""}`} aria-hidden={callIsDocked}>
        <MeetingRoom
          key={activeCallId}
          meetingId={activeCallId}
          onBrowseWorkspace={browseWorkspace}
          onCallExit={handleCallExit}
        />
      </div>
    )}
    {callIsDocked && (
      <aside className="meeting-call-dock" aria-label={t("Call continues in the workspace")}>
        <span className="meeting-call-dock-status"><i aria-hidden="true" />{t("Call continues in the workspace")}</span>
        <button type="button" onClick={restoreCall}>{t("Return to call")}</button>
      </aside>
    )}
    <UndoToast />
    </>
  );
}
