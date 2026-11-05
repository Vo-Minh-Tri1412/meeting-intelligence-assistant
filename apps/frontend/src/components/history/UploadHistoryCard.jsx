import { FileAudio, FileVideo, RefreshCw } from "lucide-react";
import StatusBadge, { PROCESSING_STATUSES } from "../common/StatusBadge";
import { formatClock, formatDateTime } from "../../lib/format";

/**
 * UploadHistoryCard — thẻ phẳng của video/audio đã tải lên. Bấm cả thẻ → /media/:id.
 *
 * @param {{ media: Object, onOpen: (media) => void, onRetry: (media) => void }} props
 */
export default function UploadHistoryCard({ media, onOpen, onRetry }) {
  const isVideo = media.kind === "video";
  const Icon = isVideo ? FileVideo : FileAudio;
  const processing = PROCESSING_STATUSES.includes(media.status);

  return (
    <article className="relative rounded-2xl border border-base-300 bg-base-100 shadow-sm transition-shadow duration-150 hover:shadow-md">
      <button
        type="button"
        onClick={() => onOpen(media)}
        aria-label={`Mở ${isVideo ? "video" : "audio"} ${media.title}`}
        className="flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
      >
        <span
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${isVideo ? "bg-accent/10 text-accent" : "bg-info/10 text-info"}`}
        >
          <Icon size={20} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-base-content">{media.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-base-content/60">
            <span>{isVideo ? "Video" : "Audio"}</span>
            <span className="tabular-nums">· {formatClock(media.durationSec)}</span>
            <StatusBadge status={media.status} progress={processing ? media.progress : undefined} size="xs" />
          </span>
          {processing && (
            <progress
              className="progress progress-warning mt-2 h-1 w-full max-w-xs"
              value={media.progress}
              max={100}
              aria-label="Tiến trình xử lý"
            />
          )}
          {media.status === "failed" && media.errorMessage && (
            <span className="mt-1 block text-xs text-error">{media.errorMessage}</span>
          )}
        </span>
        <span className="shrink-0 self-start text-right text-sm tabular-nums text-base-content/70">
          {formatDateTime(media.uploadedAt)}
        </span>
      </button>

      {media.status === "failed" && (
        <div className="flex justify-end px-4 pb-3">
          <button type="button" onClick={() => onRetry(media)} className="btn btn-error btn-outline btn-xs rounded-full">
            <RefreshCw size={12} aria-hidden /> Thử lại
          </button>
        </div>
      )}
    </article>
  );
}
