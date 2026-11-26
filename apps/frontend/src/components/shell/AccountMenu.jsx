import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, Globe, LogOut, Pencil, Settings, UserPlus, X } from "lucide-react";
import SettingsDialog from "../settings/SettingsDialog";
import ProfileDialog from "./ProfileDialog";
import UserAvatar from "./UserAvatar";
import { PROFILE_EVENT } from "../../lib/avatarImage";
import { useAuth } from "../conextAPI/authContext";
import { forgetAccountApiCall, listAccountsApiCall, logoutApiCall, switchAccountApiCall } from "../../service/apiCalls";
import { LANGUAGES } from "../../preferences/prefsModel";
import { LANGUAGE_SWITCH_ENABLED, useI18n } from "../../i18n/I18nProvider";
import { accountLabel, otherAccounts } from "./accounts";

/** Avatar (top right) → signed-in accounts for quick switching, add account, language, theme, sign out. */
export default function AccountMenu({ className = "" }) {
  const navigate = useNavigate();
  const { logoutHandle } = useAuth();
  const { t, tServer, lang, setLanguage } = useI18n();
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const rootRef = useRef(null);
  const storedEmail = localStorage.getItem("username") || "";
  const current = accounts.find((account) => account.current) || { emailId: storedEmail, displayName: "" };
  const others = otherAccounts(accounts);

  // Load once on mount (avatar shows the right name) and again whenever the menu opens.
  useEffect(() => { listAccountsApiCall().then(setAccounts).catch(() => {}); }, []);

  // Profile edits (here, in the sidebar or the profile card) update the avatar right away.
  useEffect(() => {
    const onProfile = (event) => {
      const patch = event.detail || {};
      setAccounts((list) => list.map((account) => (account.current
        ? { ...account, ...("displayName" in patch ? { displayName: patch.displayName } : {}),
          ...("avatarVersion" in patch ? { avatarVersion: patch.avatarVersion } : {}),
          ...("profileColor" in patch ? { profileColor: patch.profileColor } : {}) }
        : account)));
    };
    window.addEventListener(PROFILE_EVENT, onProfile);
    return () => window.removeEventListener(PROFILE_EVENT, onProfile);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    setError("");
    listAccountsApiCall().then(setAccounts).catch(() => {});
    const onPointer = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const switchTo = async (account) => {
    setBusy(account.emailId); setError("");
    try {
      await switchAccountApiCall(account.emailId);
      localStorage.setItem("username", account.emailId);
      // Full reload: every page, socket and cached preference belongs to the new account.
      window.location.assign("/workspace");
    } catch (requestError) {
      setError(tServer(requestError.response?.data?.msg) || t("Could not switch account."));
      setAccounts(await listAccountsApiCall().catch(() => accounts));
      setBusy("");
    }
  };

  const forget = async (account) => {
    try {
      await forgetAccountApiCall(account.emailId);
      setAccounts((list) => list.filter((item) => item.emailId !== account.emailId));
    } catch (requestError) {
      setError(tServer(requestError.response?.data?.msg) || t("Could not remove the account."));
    }
  };

  const signOut = async () => {
    try { await logoutApiCall(); } catch { /* expired sessions still clear local auth */ }
    logoutHandle();
    navigate("/login", { replace: true });
  };

  const name = accountLabel(current);
  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button type="button" onClick={() => setOpen((value) => !value)} aria-haspopup="menu" aria-expanded={open}
        aria-label={t("Account menu for {name}", { name })}
        className="grid h-9 w-9 place-items-center rounded-full outline-none ring-offset-2 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-primary-300">
        <UserAvatar email={current.emailId} name={current.displayName} avatarVersion={current.avatarVersion}
          profileColor={current.profileColor} size={36} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div role="menu" initial={{ opacity: 0, y: -6, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ type: "spring", stiffness: 500, damping: 34 }}
            className="absolute right-0 top-11 z-50 w-72 overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-left text-base-content shadow-xl">
            <button type="button" role="menuitem" className="account-menu-profile border-b border-base-300"
              onClick={() => { setOpen(false); setProfileOpen(true); }} title={t("Edit profile")}>
              <UserAvatar email={current.emailId} name={current.displayName} avatarVersion={current.avatarVersion}
                profileColor={current.profileColor} size={40} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{name}</span>
                <span className="block truncate text-xs opacity-60">{current.emailId}</span>
              </span>
              <Pencil size={14} className="account-menu-edit" aria-hidden="true" />
            </button>

            {others.length > 0 && (
              <div className="border-b border-base-300 py-1">
                <p className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide opacity-50">{t("Switch account")}</p>
                {others.map((account) => (
                  <div key={account.emailId} className="group flex items-center gap-1 pr-2 hover:bg-base-200">
                    <button type="button" role="menuitem" disabled={Boolean(busy)} onClick={() => switchTo(account)}
                      className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left disabled:opacity-50">
                      <UserAvatar email={account.emailId} name={account.displayName} avatarVersion={account.avatarVersion}
                        profileColor={account.profileColor} size={32} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{accountLabel(account)}</span>
                        <span className="block truncate text-xs opacity-60">
                          {busy === account.emailId ? t("Switching…") : account.emailId}
                        </span>
                      </span>
                    </button>
                    <button type="button" onClick={() => forget(account)} title={t("Remove from this browser")}
                      aria-label={t("Remove {email} from this browser", { email: account.emailId })}
                      className="btn btn-ghost btn-xs btn-square opacity-0 group-hover:opacity-70 focus:opacity-100">
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="py-1">
              <button type="button" role="menuitem" onClick={() => { setOpen(false); navigate("/login?add=1"); }}
                className="flex w-full items-center gap-3 px-4 py-2 text-sm hover:bg-base-200">
                <UserPlus size={16} /> {t("Add another account")}
              </button>
            </div>

            <div className="border-t border-base-300 py-1">
              {LANGUAGE_SWITCH_ENABLED && (
                <>
                  <div className="flex items-center gap-3 px-4 py-2 text-sm">
                    <Globe size={16} /> <span className="flex-1">{t("Language")}</span>
                  </div>
                  <div className="flex gap-1 px-4 pb-2">
                    {Object.entries(LANGUAGES).map(([code, label]) => (
                      <button key={code} type="button" role="menuitemradio" aria-checked={lang === code}
                        onClick={() => setLanguage(code)}
                        className={`btn btn-xs flex-1 normal-case ${lang === code ? "btn-primary" : "btn-ghost border-base-300"}`}>
                        {lang === code && <Check size={12} />} {label}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <button type="button" role="menuitem" onClick={() => { setOpen(false); setSettingsOpen(true); }}
                className="flex w-full items-center gap-3 px-4 py-2 text-sm hover:bg-base-200">
                <Settings size={16} /> {t("Settings")}
              </button>
            </div>

            <div className="border-t border-base-300 py-1">
              <button type="button" role="menuitem" onClick={signOut}
                className="flex w-full items-center gap-3 px-4 py-2 text-sm text-error hover:bg-base-200">
                <LogOut size={16} /> {t("Sign out")}
              </button>
            </div>
            {error && <p role="alert" className="border-t border-base-300 px-4 py-2 text-xs text-error">{error}</p>}
          </motion.div>
        )}
      </AnimatePresence>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <ProfileDialog open={profileOpen} onClose={() => setProfileOpen(false)} profile={current}
        onChange={(next) => setAccounts((list) => list.map((account) => (account.current ? { ...account, ...next } : account)))} />
    </div>
  );
}
