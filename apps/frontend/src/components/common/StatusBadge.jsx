
import { t as i18nT } from "../../i18n/I18nProvider";const STATUS_CONFIG = {
  queued: { label: "Queued", className: "badge-info" },
  preparing: { label: "Extracting audio", className: "badge-warning" },
  uploading: { label: "Uploading", className: "badge-info" },
  uploading_tracks: { label: "Uploading mic tracks", className: "badge-info" },
  transcribing: { label: "Transcribing", className: "badge-warning" },
  analyzing: { label: "Analyzing", className: "badge-warning" },
  ready: { label: "Ready", className: "badge-success text-white" },
  failed: { label: "Failed", className: "badge-error text-white" },
  approved: { label: "Approved", className: "badge-success badge-outline" },
  edited: { label: "Edited", className: "badge-primary badge-outline" },
};

export const PROCESSING_STATUSES = ["uploading", "uploading_tracks", "queued", "preparing", "transcribing", "analyzing"];

/**
 * StatusBadge — displays processing or review status.
 *
 * @param {{ status: string, progress?: number, size?: "sm" | "xs" }} props
 */
export default function StatusBadge({ status, progress, size = "sm" }) {
  const config = STATUS_CONFIG[status] ?? { label: status, className: "badge-ghost" };
  const showProgress = PROCESSING_STATUSES.includes(status) && Number.isFinite(progress);

  return (
    <span className={`badge ${size === "xs" ? "badge-xs" : "badge-sm"} whitespace-nowrap ${config.className}`}>
      {i18nT(config.label)}
      {showProgress && <span className="ml-1 tabular-nums">{Math.round(progress)}%</span>}
    </span>
  );
}
