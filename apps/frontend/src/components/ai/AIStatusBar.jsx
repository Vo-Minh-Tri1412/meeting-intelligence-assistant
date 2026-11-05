import { Settings, Pause, Play } from "lucide-react";

/**
 * AIStatusBar — cố định đáy sidebar.
 * Trạng thái: 'listening' | 'processing' | 'paused'
 *
 * @param {{ status: 'listening'|'processing'|'paused', onToggle: function, onSettings: function }} props
 */
export default function AIStatusBar({ status = "listening", onToggle, onSettings }) {
  const isListening = status === "listening";
  const isProcessing = status === "processing";
  const isPaused = status === "paused";

  // Tôn trọng prefers-reduced-motion
  const prefersReduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return (
    <div className="border-t border-base-300 bg-neutral px-3 py-2 text-neutral-content">
      <div className="flex items-center gap-2">
        {/* Dot trạng thái */}
        {isListening && (
          <span
            className={["status bg-success rounded-full w-2.5 h-2.5 shrink-0", prefersReduced ? "" : "animate-pulse"].join(" ")}
            aria-label="AI đang lắng nghe"
          />
        )}
        {isProcessing && (
          <span
            className="status bg-warning rounded-full w-2.5 h-2.5 shrink-0"
            aria-label="AI đang phân tích"
          />
        )}
        {isPaused && (
          <span
            className="rounded-full w-2.5 h-2.5 shrink-0 bg-gray-400"
            aria-label="AI đã tạm dừng"
          />
        )}

        {/* Nhãn trạng thái */}
        <span className="flex-1 text-xs font-medium">
          {isListening && "AI đang lắng nghe"}
          {isProcessing && "AI đang phân tích..."}
          {isPaused && "AI đã tạm dừng"}
        </span>

        {/* Sóng âm (chỉ khi lắng nghe) */}
        {isListening && !prefersReduced && <AudioWave />}

        {/* Spinner khi phân tích */}
        {isProcessing && (
          <span className="loading loading-spinner loading-xs text-warning" aria-hidden />
        )}

        {/* Nút Tạm dừng / Bật lại */}
        <button
          aria-label={isPaused ? "Bật lại AI" : "Tạm dừng AI"}
          onClick={onToggle}
          className="btn btn-xs rounded-full border-0 bg-call-control text-white hover:bg-primary-400/40 transition-colors duration-150"
        >
          {isPaused ? <Play size={12} aria-hidden /> : <Pause size={12} aria-hidden />}
        </button>

        {/* Nút Cài đặt */}
        <button
          aria-label="Cài đặt AI"
          onClick={onSettings}
          className="btn btn-xs btn-ghost btn-circle text-primary-300 hover:bg-call-control transition-colors duration-150"
        >
          <Settings size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** Sóng âm SVG động */
function AudioWave() {
  const bars = [3, 5, 7, 5, 3, 6, 8, 6, 3];
  return (
    <svg
      width="36"
      height="16"
      viewBox="0 0 36 16"
      aria-hidden
      className="text-primary-300"
    >
      {bars.map((h, i) => (
        <rect
          key={i}
          x={i * 4}
          y={(16 - h) / 2}
          width="2.5"
          height={h}
          rx="1"
          fill="currentColor"
          style={{
            animation: `wave ${0.6 + i * 0.08}s ease-in-out infinite alternate`,
            transformOrigin: "center",
          }}
        />
      ))}
      <style>{`
        @keyframes wave {
          from { transform: scaleY(0.4); }
          to   { transform: scaleY(1.2); }
        }
        @media (prefers-reduced-motion: reduce) {
          rect { animation: none !important; }
        }
      `}</style>
    </svg>
  );
}
