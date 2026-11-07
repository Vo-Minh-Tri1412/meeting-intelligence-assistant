import { Navigate, Route, Routes } from "react-router-dom";
import MediaPlayerPage from "../pages/MediaPlayerPage";
import LoginScreen from "../components/authentication/LoginScreen";
import SignupScreen from "../components/authentication/SignupScreen";
import Workspace from "../components/workspace/Workspace";
import MeetingRoom from "../components/meeting/MeetingRoom";
import { NotFound } from "../NotFound";

/**
 * Application routes (real backend-connected pages only):
 *   /                    -> /workspace
 *   /workspace           -> Meeting workspace & uploaded media library
 *   /media/:mediaId      -> Uploaded video/audio player + ASR transcript + Gemini AI analysis
 *   /meet/:meetingId     -> Up to 6-participant WebRTC mesh meeting room
 *   /login, /signup      -> Account authentication
 */
export default function AppRoutes() {
  return (
    <Routes>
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
      <Route path="/workspace" element={<div className="h-full overflow-auto"><Workspace /></div>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
