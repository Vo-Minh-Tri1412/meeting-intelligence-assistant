import { useState, useEffect, useCallback, useRef } from "react";

const STORAGE_KEY = "ai-panel:sidebar-width";
const DEFAULT_SIDEBAR_PCT = 30;
const MIN_SIDEBAR_PX = 320;
const MAX_SIDEBAR_PCT = 60;
const MIN_CALL_PX = 480;
const STEP_SMALL = 2;
const STEP_LARGE = 10;

/**
 * Hook quản lý kéo thả để chỉnh độ rộng hai cột.
 * Cập nhật CSS variable `--sidebar-w` trực tiếp để tránh re-render toàn cây.
 *
 * @param {React.RefObject<HTMLElement>} containerRef - ref của phần tử bọc ngoài
 * @returns {{
 *   sidebarPct: number,
 *   isDragging: boolean,
 *   isCollapsed: boolean,
 *   splitterRef: React.RefObject,
 *   onPointerDown: function,
 *   onKeyDown: function,
 *   toggleCollapse: function,
 *   resetToDefault: function,
 * }}
 */
export function useResizablePanel(containerRef) {
  const savedPct = parseFloat(localStorage.getItem(STORAGE_KEY));
  const initialPct =
    !isNaN(savedPct) && savedPct >= 0 && savedPct <= MAX_SIDEBAR_PCT
      ? savedPct
      : DEFAULT_SIDEBAR_PCT;

  const [sidebarPct, setSidebarPct] = useState(initialPct);
  const [isDragging, setIsDragging] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const splitterRef = useRef(null);
  const rafRef = useRef(null);
  const pctRef = useRef(sidebarPct);

  // Áp dụng CSS variable không qua re-render
  const applyWidth = useCallback((pct) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      document.documentElement.style.setProperty("--sidebar-w", `${pct}%`);
    });
  }, []);

  // Clamp giá trị % về min/max
  const clamp = useCallback(
    (pct) => {
      if (!containerRef.current) return pct;
      const totalW = containerRef.current.offsetWidth;
      const minPct = (MIN_SIDEBAR_PX / totalW) * 100;
      const maxPct = Math.min(
        MAX_SIDEBAR_PCT,
        ((totalW - MIN_CALL_PX) / totalW) * 100
      );
      return Math.max(minPct, Math.min(maxPct, pct));
    },
    [containerRef]
  );

  // Cập nhật state + localStorage + CSS var
  const commitPct = useCallback(
    (pct) => {
      const clamped = clamp(pct);
      pctRef.current = clamped;
      setSidebarPct(clamped);
      applyWidth(clamped);
      localStorage.setItem(STORAGE_KEY, String(clamped));
    },
    [clamp, applyWidth]
  );

  // Khởi tạo CSS var khi mount
  useEffect(() => {
    applyWidth(sidebarPct);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Pointer drag handlers
  const onPointerDown = useCallback(
    (e) => {
      if (!containerRef.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsDragging(true);

      // Chặn iframe/video bắt sự kiện khi kéo
      document.body.style.userSelect = "none";
      const iframes = document.querySelectorAll("iframe, video");
      iframes.forEach((el) => el.classList.add("pointer-events-none"));

      const startX = e.clientX;
      const startPct = pctRef.current;
      const totalW = containerRef.current.offsetWidth;

      const onMove = (ev) => {
        const delta = startX - ev.clientX; // kéo trái → sidebar to ra
        const newPct = startPct + (delta / totalW) * 100;
        const clamped = clamp(newPct);
        pctRef.current = clamped;
        applyWidth(clamped);
      };

      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        setIsDragging(false);
        document.body.style.userSelect = "";
        iframes.forEach((el) => el.classList.remove("pointer-events-none"));
        commitPct(pctRef.current);
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    },
    [containerRef, clamp, applyWidth, commitPct]
  );

  // Phím mũi tên khi focus vào splitter
  const onKeyDown = useCallback(
    (e) => {
      let delta = 0;
      if (e.key === "ArrowLeft") delta = e.shiftKey ? STEP_LARGE : STEP_SMALL;
      else if (e.key === "ArrowRight") delta = -(e.shiftKey ? STEP_LARGE : STEP_SMALL);
      else if (e.key === "Home") { commitPct(MAX_SIDEBAR_PCT); return; }
      else if (e.key === "End") {
        if (!containerRef.current) return;
        const minPct = (MIN_SIDEBAR_PX / containerRef.current.offsetWidth) * 100;
        commitPct(minPct);
        return;
      } else return;

      e.preventDefault();
      commitPct(pctRef.current + delta);
    },
    [containerRef, commitPct]
  );

  // Double-click reset
  const resetToDefault = useCallback(() => {
    commitPct(DEFAULT_SIDEBAR_PCT);
  }, [commitPct]);

  // Thu gọn / mở sidebar
  const toggleCollapse = useCallback(() => {
    setIsCollapsed((prev) => {
      if (prev) {
        // Mở lại — phục hồi giá trị cũ
        applyWidth(pctRef.current);
      } else {
        applyWidth(0);
      }
      return !prev;
    });
  }, [applyWidth]);

  return {
    sidebarPct,
    isDragging,
    isCollapsed,
    splitterRef,
    onPointerDown,
    onKeyDown,
    toggleCollapse,
    resetToDefault,
  };
}
