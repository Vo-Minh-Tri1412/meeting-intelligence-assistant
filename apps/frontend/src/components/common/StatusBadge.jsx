const STATUS_CONFIG = {
  queued: { label: "Đang chờ xử lý", className: "badge-info" },
  preparing: { label: "Đang tách âm thanh", className: "badge-warning" },
  // Trạng thái xử lý media
  uploading: { label: "Đang tải lên", className: "badge-info" },
  transcribing: { label: "Đang chuyển thành văn bản", className: "badge-warning" },
  analyzing: { label: "Đang phân tích", className: "badge-warning" },
  ready: { label: "Sẵn sàng", className: "badge-success text-white" },
  failed: { label: "Lỗi", className: "badge-error text-white" },
  // Trạng thái event đã tạo trong cuộc họp
  approved: { label: "Đã duyệt", className: "badge-success badge-outline" },
  edited: { label: "Đã sửa", className: "badge-primary badge-outline" },
};

export const PROCESSING_STATUSES = ["uploading", "queued", "preparing", "transcribing", "analyzing"];

/**
 * StatusBadge — badge trạng thái xử lý / duyệt.
 *
 * @param {{ status: string, progress?: number, size?: "sm" | "xs" }} props
 */
export default function StatusBadge({ status, progress, size = "sm" }) {
  const config = STATUS_CONFIG[status] ?? { label: status, className: "badge-ghost" };
  const showProgress = PROCESSING_STATUSES.includes(status) && Number.isFinite(progress);

  return (
    <span className={`badge ${size === "xs" ? "badge-xs" : "badge-sm"} whitespace-nowrap ${config.className}`}>
      {config.label}
      {showProgress && <span className="ml-1 tabular-nums">{Math.round(progress)}%</span>}
    </span>
  );
}
