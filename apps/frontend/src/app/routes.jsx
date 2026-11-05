import { Navigate, Route, Routes } from "react-router-dom";
import AppShell from "../layouts/AppShell";
import CalendarPage from "../pages/CalendarPage";
import HistoryPage from "../pages/HistoryPage";
import MeetingPage from "../pages/MeetingPage";
import MediaPlayerPage from "../pages/MediaPlayerPage";
import LoginScreen from "../components/authentication/LoginScreen";
import SignupScreen from "../components/authentication/SignupScreen";
import Workspace from "../components/workspace/Workspace";
import MeetingRoom from "../components/meeting/MeetingRoom";
import { NotFound } from "../NotFound";

/**
 * Bảng route:
 *   /                    → /calendar
 *   /calendar            → Menu · Lịch / Events
 *   /history             → Menu · Lịch sử họp (?tab=online | uploads)
 *   /meeting/:meetingId  → Cuộc họp online + AI Panel
 *   /media/:mediaId      → Trang phát video/audio + AI Panel
 *   /meet/:meetingId     → Phòng họp video WebRTC (MeetingRoom)
 */
export default function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/calendar" replace />} />

      <Route element={<AppShell />}>
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/history" element={<HistoryPage />} />
      </Route>

      <Route path="/meeting/:meetingId" element={<MeetingPage />} />
      <Route path="/media/:mediaId" element={<MediaPlayerPage />} />
      <Route path="/meet/:meetingId" element={<MeetingRoom />} />

      {/* Màn hình cũ, giữ nguyên */}
      <Route path="/login" element={<div className="App h-full overflow-auto"><LoginScreen /></div>} />
      <Route path="/signup" element={<div className="App h-full overflow-auto"><SignupScreen /></div>} />
      <Route path="/workspace" element={<div className="h-full overflow-auto"><Workspace /></div>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
