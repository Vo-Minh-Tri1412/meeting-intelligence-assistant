import { useCallback, useEffect, useRef } from "react";
import { PanelRightOpen, X } from "lucide-react";
import ResizableSplitter from "../components/layout/ResizableSplitter";
import { useMediaQuery } from "../hooks/useMediaQuery";

/**
 * SplitLayout — bố cục hai cột dùng chung cho /meeting và /media.
 * ≥1024px: cột trái | thanh kéo | panel phải (ResizableSplitter).
 * <1024px: cột trái chiếm toàn bộ; panel phải thành drawer trượt từ phải.
 * Drawer được điều khiển từ ngoài (nút trên TopBar, xem `PanelToggleButton`).
 *
 * @param {{
 *   left: React.ReactNode, right: React.ReactNode, panelLabel?: string,
 *   drawerOpen: boolean, onDrawerOpenChange: (open: boolean) => void,
 * }} props
 */
export default function SplitLayout({ left, right, panelLabel = "Trợ lý AI", drawerOpen, onDrawerOpenChange }) {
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

      {/* Nền mờ */}
      <div
        className={[
          "fixed inset-0 z-40 bg-black/40 transition-opacity duration-200 motion-reduce:transition-none",
          drawerOpen ? "opacity-100" : "pointer-events-none opacity-0",
        ].join(" ")}
        onClick={close}
        aria-hidden
      />

      {/* Drawer — luôn giữ panel trong cây để không mất trạng thái khi đóng */}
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
          <button ref={closeButtonRef} type="button" onClick={close} aria-label={`Đóng ${panelLabel}`} className="btn btn-ghost btn-circle btn-sm">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1">{right}</div>
      </aside>
    </div>
  );
}

/** Nút mở drawer panel trên TopBar — chỉ hiện ở màn hình < 1024px. */
export function PanelToggleButton({ open, onClick, label = "Trợ lý AI" }) {
  return (
    <button
      type="button"
      data-panel-toggle
      onClick={onClick}
      aria-expanded={open}
      aria-label={`Mở ${label}`}
      className="btn btn-sm h-10 shrink-0 rounded-full border-0 bg-primary-400 px-3 text-white hover:bg-primary-300 hover:text-neutral lg:hidden"
    >
      <PanelRightOpen size={18} strokeWidth={1.75} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}
