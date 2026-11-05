import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { EVENT_TYPE_STYLES, eventTimeLabel } from "./eventStyles";
import { formatWeekdayShort } from "../../lib/format";

/**
 * DayEventList — danh sách event của một ngày (hoặc kết quả tìm kiếm).
 * Event do AI tạo có tag [AI] và liên kết về cuộc họp / video nguồn.
 *
 * @param {{ title: string, events: Array, showDate?: boolean, emptyText?: string, compact?: boolean }} props
 */
export default function DayEventList({ title, events, showDate = false, emptyText = "Không có sự kiện nào", compact = false }) {
  return (
    <section aria-label={title}>
      <h3 className={`mb-2 font-semibold text-base-content/70 ${compact ? "text-xs" : "text-sm"}`}>{title}</h3>

      {events.length === 0 ? (
        <p className="rounded-xl bg-base-200 py-4 text-center text-sm text-base-content/50">{emptyText}</p>
      ) : (
        <ul className="space-y-1.5">
          {events.map((ev) => {
            const style = EVENT_TYPE_STYLES[ev.type] ?? EVENT_TYPE_STYLES.existing;
            const isAI = ev.type !== "existing";
            const sourcePath = ev.source ? `/${ev.source.kind === "media" ? "media" : "meeting"}/${ev.source.id}` : null;

            return (
              <li
                key={ev.id}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-base-100 px-3 py-2 ${
                  compact ? "text-xs" : "text-sm"
                } border border-base-300`}
              >
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${style.dot}`} title={style.label} aria-hidden />
                <span className="shrink-0 tabular-nums text-base-content/60">
                  {showDate && `${formatWeekdayShort(ev.date)} · `}
                  {eventTimeLabel(ev)}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-base-content">{ev.title}</span>
                {isAI && <span className="badge badge-primary badge-xs">AI</span>}
                {ev.type === "preview" && <span className="text-xs text-blue-700">chưa duyệt</span>}
                {sourcePath && (
                  <Link
                    to={sourcePath}
                    className="inline-flex w-full items-center gap-0.5 text-xs text-primary hover:underline sm:w-auto"
                    aria-label={`Mở ${ev.source.kind === "media" ? "video/audio" : "cuộc họp"} nguồn: ${ev.source.title}`}
                  >
                    từ “{ev.source.title}”
                    <ArrowUpRight size={12} aria-hidden />
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
