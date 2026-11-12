import { useCallback, useEffect, useRef } from "react";
import { PanelRightOpen, X } from "lucide-react";
import ResizableSplitter from "../components/layout/ResizableSplitter";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { t as i18nT } from "../i18n/I18nProvider";

/**
 * SplitLayout — responsive two-column layout for the media player and AI analysis panel.
 * >=1024px: left pane | draggable splitter | right pane.
 * <1024px: full-width left pane with slide-over right drawer.
 *
 * @param {{
 *   left: React.ReactNode, right: React.ReactNode, panelLabel?: string,
 *   drawerOpen: boolean, onDrawerOpenChange: (open: boolean) => void,
 * }} props
 */
export default function SplitLayout({ left, right, panelLabel = "AI Analysis", drawerOpen, onDrawerOpenChange }) {
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const closeButtonRef = useRef(null);

  useEffect(() => {
    if (isDesktop && drawerOpen) onDrawerOpenChange(false);
  }, [isDesktop, drawerOpen, onDrawerOpenChange]);

  const close = useCallback(() => {
    onDrawerOpenChange(false);
    document.querySelector("[data-panel-toggle]")?.focus();
  }, [onDrawerOpenChange]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    closeButtonRef.current?.focus();
    const onKeyDown = (e) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, close]);

  if (isDesktop) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <ResizableSplitter>
          {left}
          {right}
        </ResizableSplitter>
      </div>
    );
  }

  return (
    <div className="relative h-full overflow-hidden">
      <div className="h-full w-full overflow-hidden">{left}</div>

      <div
        className={[
          "fixed inset-0 z-40 bg-black/40 transition-opacity duration-200 motion-reduce:transition-none",
          drawerOpen ? "opacity-100" : "pointer-events-none opacity-0",
        ].join(" ")}
        onClick={close}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={panelLabel}
        aria-hidden={!drawerOpen}
        className={[
          "fixed right-0 top-0 z-50 flex h-full w-[min(420px,92vw)] flex-col bg-base-100 shadow-xl",
          "transition-transform duration-200 motion-reduce:transition-none",
          drawerOpen ? "translate-x-0" : "invisible translate-x-full",
        ].join(" ")}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-base-300 px-3">
          <span className="text-sm font-semibold">{panelLabel}</span>
          <button ref={closeButtonRef} type="button" onClick={close} aria-label={i18nT("Close {panelLabel}", { panelLabel })} className="btn btn-ghost btn-circle btn-sm">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1">{right}</div>
      </aside>
    </div>
  );
}

/** Drawer toggle button shown on TopBar when viewport < 1024px. */
export function PanelToggleButton({ open, onClick, label = "AI Analysis" }) {
  return (
    <button
      type="button"
      data-panel-toggle
      onClick={onClick}
      aria-expanded={open}
      aria-label={i18nT("Open {label}", { label })}
      className="btn btn-sm h-10 shrink-0 rounded-full border-0 bg-primary-400 px-3 text-white hover:bg-primary-300 hover:text-neutral lg:hidden"
    >
      <PanelRightOpen size={18} strokeWidth={1.75} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}
