import { RefreshCw } from "lucide-react";

const PROCESSING_LABELS = {
  queued: "Đang chờ lượt xử lý…",
  preparing: "Đang tách âm thanh từ tệp…",
  uploading: "Đang tải lên…",
  transcribing: "Đang chuyển thành văn bản…",
  analyzing: "Đang phân tích…",
};

/**
 * MediaStatusBar — AI Status Bar của trang phát (thay cho thanh "đang lắng nghe" của cuộc họp).
 * Không có sóng âm và nút tạm dừng.
 *
 * @param {{ status: string, progress?: number, onReanalyze?: () => void, onRetry?: () => void }} props
 */
export default function MediaStatusBar({ status, progress, onReanalyze, onRetry }) {
  const processing = status in PROCESSING_LABELS;

  return (
    <div className="shrink-0 border-t border-base-300 bg-neutral px-3 py-2 text-neutral-content" aria-live="polite">
      <div className="flex items-center gap-2">
        <span
          className={[
            "h-2.5 w-2.5 shrink-0 rounded-full",
            status === "ready" ? "bg-success" : status === "failed" ? "bg-error" : "bg-warning",
          ].join(" ")}
          aria-hidden
        />
        <span className="flex-1 text-xs font-medium">
          {status === "ready" && "Đã xử lý xong"}
          {status === "failed" && "Lỗi xử lý"}
          {processing && (
            <>
              {PROCESSING_LABELS[status]} {progress != null && <span className="tabular-nums">{Math.round(progress)}%</span>}
            </>
          )}
        </span>

        {processing && <span className="loading loading-spinner loading-xs text-warning" aria-hidden />}

        {status === "ready" && onReanalyze && (
          <button
            type="button"
            onClick={onReanalyze}
            className="btn btn-xs rounded-full border-0 bg-call-control text-white hover:bg-primary-400/40"
          >
            <RefreshCw size={12} aria-hidden /> Phân tích lại
          </button>
        )}
        {status === "failed" && (
          <button type="button" onClick={onRetry} className="btn btn-xs rounded-full border-0 bg-error text-white hover:brightness-110">
            <RefreshCw size={12} aria-hidden /> Thử lại
          </button>
        )}
      </div>

      {processing && (
        <progress className="progress progress-warning mt-1.5 h-1 w-full" value={progress} max={100} aria-label="Tiến trình phân tích" />
      )}
    </div>
  );
}
