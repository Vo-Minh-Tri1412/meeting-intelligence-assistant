import { Link } from "react-router-dom";
import { ArrowLeft, AudioLines, Menu, Plus, Upload, Video } from "lucide-react";
import AccountMenu from "./AccountMenu";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

function Logo({ compact = false }) {
  const t = useT();
  return (
    <Link
      to="/workspace"
      className="flex items-center gap-2 rounded-full pr-2 outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
      aria-label={t("Meeting Intelligence — back to workspace")}
    >
      <span className="grid h-8 w-8 place-items-center rounded-full bg-primary-400 text-white">
        <AudioLines size={18} strokeWidth={1.75} aria-hidden />
      </span>
      {!compact && <span className="hidden whitespace-nowrap font-semibold sm:inline">{t("Meeting Intelligence")}</span>}
    </Link>
  );
}

/**
 * TopBar — shared top navigation bar for media player and workspace views.
 *
 * @param {{
 *   variant?: "menu" | "room",
 *   onToggleNav?: () => void, navOpen?: boolean,
 *   onNewMeeting?: () => void, onUpload?: () => void,
 *   title?: string, meta?: React.ReactNode, onBack?: () => void,
 *   actions?: React.ReactNode,
 * }} props
 */
export default function TopBar({ variant = "menu", onToggleNav, navOpen, onNewMeeting, onUpload, title, meta, onBack, actions }) {
  const t = useT();
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 bg-neutral px-2 text-neutral-content sm:gap-3 sm:px-4">
      {variant === "menu" ? (
        <>
          <button
            type="button"
            onClick={onToggleNav}
            aria-label={navOpen ? i18nT("Collapse navigation") : i18nT("Expand navigation")}
            aria-expanded={navOpen}
            className="btn btn-ghost btn-circle btn-sm hidden text-neutral-content hover:bg-white/10 lg:inline-flex"
          >
            <Menu size={20} strokeWidth={1.75} aria-hidden />
          </button>
          <Logo />

          <div className="ml-auto flex items-center gap-2">
            {onNewMeeting && (
              <button
                type="button"
                onClick={onNewMeeting}
                className="btn btn-sm hidden h-10 rounded-full border-0 bg-primary-400 px-4 text-white hover:bg-primary-300 hover:text-neutral lg:inline-flex"
              >
                <Video size={18} strokeWidth={1.75} aria-hidden /> {t("New meeting")}
              </button>
            )}
            {onUpload && (
              <button
                type="button"
                onClick={onUpload}
                className="btn btn-sm btn-outline hidden h-10 rounded-full border-primary-300 px-4 text-primary-300 hover:border-primary-300 hover:bg-primary-300/10 hover:text-primary-300 lg:inline-flex"
              >
                <Upload size={18} strokeWidth={1.75} aria-hidden /> {t("Upload")}
              </button>
            )}

            {(onNewMeeting || onUpload) && (
              <div className="dropdown dropdown-end lg:hidden">
                <div
                  tabIndex={0}
                  role="button"
                  aria-label={t("Actions")}
                  aria-haspopup="menu"
                  className="btn btn-circle h-10 min-h-0 w-10 border-0 bg-primary-400 text-white hover:bg-primary-300"
                >
                  <Plus size={20} aria-hidden />
                </div>
                <ul tabIndex={0} role="menu" className="menu dropdown-content z-50 mt-2 w-56 rounded-box bg-base-100 p-2 text-base-content shadow-lg">
                  {onNewMeeting && (
                    <li role="none">
                      <button type="button" role="menuitem" onClick={onNewMeeting}>
                        <Video size={16} strokeWidth={1.75} aria-hidden /> {t("New meeting")}
                      </button>
                    </li>
                  )}
                  {onUpload && (
                    <li role="none">
                      <button type="button" role="menuitem" onClick={onUpload}>
                        <Upload size={16} strokeWidth={1.75} aria-hidden /> {t("Upload video / audio")}
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            )}

            <AccountMenu />
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={onBack}
            className="btn btn-ghost btn-sm h-10 shrink-0 rounded-full px-2 text-neutral-content hover:bg-white/10 sm:px-3"
          >
            <ArrowLeft size={18} strokeWidth={1.75} aria-hidden />
            <span className="hidden sm:inline">{t("Back to workspace")}</span>
          </button>
          <div className="h-6 w-px shrink-0 bg-white/15" aria-hidden />
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <h1 className="truncate text-sm font-semibold sm:text-base">{title}</h1>
            {meta && <div className="hidden min-w-0 items-center gap-2 text-xs text-neutral-content/70 md:flex">{meta}</div>}
          </div>
          {actions}
          <AccountMenu />
        </>
      )}
    </header>
  );
}
