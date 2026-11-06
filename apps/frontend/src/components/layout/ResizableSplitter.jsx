import { useRef } from "react";
import { ChevronRight, ChevronLeft } from "lucide-react";
import { useResizablePanel } from "../../hooks/useResizablePanel";

/**
 * ResizableSplitter — thanh kéo dọc giữa cột cuộc gọi và sidebar.
 *
 * @param {{ children: [React.ReactNode, React.ReactNode] }} props
 *   children[0] = cột trái (cuộc gọi), children[1] = cột phải (sidebar)
 */
export default function ResizableSplitter({ children }) {
  const containerRef = useRef(null);
  const {
    sidebarPct,
    isDragging,
    isCollapsed,
    onPointerDown,
    onKeyDown,
    toggleCollapse,
    resetToDefault,
  } = useResizablePanel(containerRef);

  const [leftChild, rightChild] = children;

  return (
    <div ref={containerRef} className="flex flex-1 overflow-hidden">
      {/* Cột trái — cuộc gọi */}
      <div
        className="min-w-[480px] overflow-hidden"
        style={{ width: `calc(100% - var(--sidebar-w, 30%))` }}
      >
        {leftChild}
      </div>

      {/* Thanh kéo */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Kéo để thay đổi độ rộng sidebar"
        aria-valuenow={Math.round(sidebarPct)}
        aria-valuemin={0}
        aria-valuemax={60}
        tabIndex={0}
        className={[
          "group relative w-splitter shrink-0 cursor-col-resize select-none touch-none outline-none",
          "focus-visible:ring-2 focus-visible:ring-primary-300",
        ].join(" ")}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={resetToDefault}
      >
        {/* Vạch hiển thị */}
        <div
          className={[
            "mx-auto h-full w-1 transition-colors duration-150",
            isDragging
              ? "bg-primary"
              : "bg-base-300 group-hover:bg-primary-400",
          ].join(" ")}
        />

        {/* Tooltip tỉ lệ khi kéo */}
        {isDragging && (
          <span className="badge badge-neutral badge-sm absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap pointer-events-none">
            {Math.round(100 - sidebarPct)}% | {Math.round(sidebarPct)}%
          </span>
        )}

        {/* Nút thu gọn sidebar */}
        <button
          aria-label={isCollapsed ? "Mở sidebar" : "Thu gọn sidebar"}
          onClick={toggleCollapse}
          className={[
            "btn btn-circle btn-xs absolute top-1/2 -translate-y-1/2 -translate-x-1/2",
            "border border-base-300 bg-base-100 shadow",
            "opacity-0 group-hover:opacity-100 transition-opacity duration-150",
          ].join(" ")}
        >
          {isCollapsed ? (
            <ChevronLeft size={12} aria-hidden />
          ) : (
            <ChevronRight size={12} aria-hidden />
          )}
        </button>
      </div>

      {/* Cột phải — sidebar */}
      <div
        className={[
          "flex flex-col bg-base-100 border-l border-base-300 min-w-[320px] overflow-hidden",
          "transition-[width] duration-150",
          isCollapsed ? "!min-w-0 !w-0" : "",
        ].join(" ")}
        style={{ width: `var(--sidebar-w, 30%)` }}
        aria-hidden={isCollapsed}
      >
        {rightChild}
      </div>
    </div>
  );
}
