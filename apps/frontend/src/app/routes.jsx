import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import MediaPlayerPage from "../pages/MediaPlayerPage";
import LoginScreen from "../components/authentication/LoginScreen";
import SignupScreen from "../components/authentication/SignupScreen";
import Workspace from "../components/workspace/Workspace";
import MeetingRoom from "../components/meeting/MeetingRoom";
import { NotFound } from "../NotFound";
import UndoToast from "../components/common/UndoToast";

/**
 * Application routes (real backend-connected pages only):
 *   /                    -> /workspace
 *   /workspace           -> Meeting workspace & uploaded media library
 *   /media/:mediaId      -> Uploaded video/audio player + ASR transcript + Gemini AI analysis
 *   /meet/:meetingId     -> Up to 6-participant self-hosted mediasoup SFU meeting room
 *   /login, /signup      -> Account authentication
 */
export default function AppRoutes() {
  const location = useLocation();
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
      <Route path="/lab" element={<Navigate to="/workspace?view=lab" replace />} />
      <Route path="/history" element={<Navigate to="/workspace?view=uploads" replace />} />
      <Route path="/uploads" element={<Navigate to="/workspace?view=uploads" replace />} />

      <Route path="/media/:mediaId" element={<MediaPlayerPage />} />
      <Route path="/meet/:meetingId" element={<div className="h-full overflow-hidden"><MeetingRoom /></div>} />

      <Route path="/login" element={<div className="App h-full overflow-auto"><LoginScreen /></div>} />
      <Route path="/signup" element={<div className="App h-full overflow-auto"><SignupScreen /></div>} />
      <Route path="/workspace" element={<div className="h-full overflow-hidden"><Workspace /></div>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
      </motion.div>
    </AnimatePresence>
    <UndoToast />
    </>
  );
}
