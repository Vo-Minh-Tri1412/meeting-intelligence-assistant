import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { LayoutGrid, LogOut, Palette } from "lucide-react";
import SettingsDialog from "../settings/SettingsDialog";
import { useAuth } from "../conextAPI/authContext";
import { logoutApiCall } from "../../service/apiCalls";

const FALLBACK_EMAIL = "signed-in-user";

/** AccountMenu — circular avatar + email dropdown with Workspace & Sign out actions. */
export default function AccountMenu() {
  const navigate = useNavigate();
  const { logoutHandle } = useAuth();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const email = localStorage.getItem("username") || FALLBACK_EMAIL;
  const initials = email.slice(0, 2).toUpperCase();

  const handleLogout = async () => {
    try { await logoutApiCall(); } catch { /* Expired sessions still clear local auth. */ }
    logoutHandle();
    navigate("/login", { replace: true });
  };

  return (
    <div className="dropdown dropdown-end">
      <div
        tabIndex={0}
        role="button"
        aria-label={`Account ${email}`}
        aria-haspopup="menu"
        className="flex h-10 items-center gap-2 rounded-full px-1 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary-300 xl:pr-3"
      >
        <span className="grid h-8 w-8 place-items-center rounded-full bg-primary-300 text-xs font-bold text-neutral">
          {initials}
        </span>
        <span className="hidden max-w-[180px] truncate text-sm xl:inline">{email}</span>
      </div>
      <ul tabIndex={0} role="menu" className="menu dropdown-content z-50 mt-2 w-56 rounded-box bg-base-100 p-2 text-base-content shadow-lg">
        <li className="menu-title truncate text-xs">{email}</li>
        <li role="none">
          <button type="button" role="menuitem" onClick={() => navigate("/workspace?view=uploads")}>
            <LayoutGrid size={16} strokeWidth={1.75} aria-hidden /> Workspace
          </button>
        </li>
        <li role="none">
          <button type="button" role="menuitem" onClick={() => setSettingsOpen(true)}>
            <Palette size={16} strokeWidth={1.75} aria-hidden /> Cài đặt giao diện
          </button>
        </li>
        <li role="none">
          <button type="button" role="menuitem" onClick={handleLogout} className="text-error">
            <LogOut size={16} strokeWidth={1.75} aria-hidden /> Sign out
          </button>
        </li>
      </ul>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
