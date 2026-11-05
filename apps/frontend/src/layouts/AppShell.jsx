import { useCallback, useMemo, useState } from "react";
import { Outlet } from "react-router-dom";
import TopBar from "../components/shell/TopBar";
import SideNav from "../components/shell/SideNav";
import NewMeetingModal from "../components/modals/NewMeetingModal";
import UploadModal from "../components/modals/UploadModal";

/**
 * AppShell — khung trang Menu: TopBar + SideNav + vùng nội dung theo route.
 * Trang con mở hộp thoại qua `useOutletContext()` → { openNewMeeting, openUpload }.
 */
export default function AppShell() {
  const [navOpen, setNavOpen] = useState(true);
  const [modal, setModal] = useState(null); // "meeting" | "upload" | null

  const openNewMeeting = useCallback(() => setModal("meeting"), []);
  const openUpload = useCallback(() => setModal("upload"), []);
  const closeModal = useCallback(() => setModal(null), []);
  const outletContext = useMemo(() => ({ openNewMeeting, openUpload }), [openNewMeeting, openUpload]);

  return (
    <div className="flex h-full flex-col bg-base-200 text-base-content">
      <TopBar
        variant="menu"
        navOpen={navOpen}
        onToggleNav={() => setNavOpen((v) => !v)}
        onNewMeeting={openNewMeeting}
        onUpload={openUpload}
      />

      <div className="flex min-h-0 flex-1">
        <SideNav collapsed={!navOpen} />
        <main className="min-w-0 flex-1 overflow-y-auto pb-16 lg:pb-0">
          <Outlet context={outletContext} />
        </main>
      </div>

      <NewMeetingModal open={modal === "meeting"} onClose={closeModal} />
      <UploadModal open={modal === "upload"} onClose={closeModal} />
    </div>
  );
}
