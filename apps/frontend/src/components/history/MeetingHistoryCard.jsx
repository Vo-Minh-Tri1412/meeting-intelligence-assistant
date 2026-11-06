import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, ChevronDown, ClipboardList, MessagesSquare, Users } from "lucide-react";
import StatusBadge from "../common/StatusBadge";
import { formatDateTime, formatWeekdayShort } from "../../lib/format";

/** Một dòng event/task đã tạo trong cuộc họp. */
function EventRow({ event }) {
  const isTask = event.kind === "task";
  const Icon = isTask ? ClipboardList : CalendarDays;
  const detail = isTask
    ? [event.owner, event.due && `hạn ${formatWeekdayShort(event.due)}`].filter(Boolean).join(" · ")
    : `${formatWeekdayShort(event.date)}${event.time ? ` ${event.time}` : ""}`;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-base-200 px-3 py-2 text-sm">
      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${isTask ? "bg-info/10 text-info" : "bg-accent/10 text-accent"}`}>
        <Icon size={16} strokeWidth={1.75} aria-label={isTask ? "Task" : "Event"} />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{event.title}</span>
      <span className="text-xs text-base-content/60">{detail}</span>
      <StatusBadge status={event.status} size="xs" />
    </li>
  );
}

/**
 * MeetingHistoryCard — thẻ accordion: đóng → tên, thời gian, số người, số event;
 * mở → danh sách event/task đã được duyệt trong cuộc họp.
 *
 * @param {{ meeting: Object, defaultOpen?: boolean }} props
 */
export default function MeetingHistoryCard({ meeting, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const eventCount = meeting.events.length;

  return (
    <article className="rounded-2xl border border-base-300 bg-base-100 shadow-sm transition-shadow duration-150 hover:shadow-md">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-50 text-primary">
          <MessagesSquare size={20} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-base-content">{meeting.title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-base-content/60">
            <span className="inline-flex items-center gap-1">
              <Users size={12} aria-hidden /> {meeting.participants} người
            </span>
            <span>{eventCount ? `${eventCount} event/task` : "Chưa có event"}</span>
          </span>
        </span>
        <span className="shrink-0 text-right text-sm tabular-nums text-base-content/70">{formatDateTime(meeting.startedAt)}</span>
        <ChevronDown
          size={18}
          aria-hidden
          className={`shrink-0 text-base-content/50 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div id={panelId} className="border-t border-base-300 px-4 pb-4 pt-3">
          {eventCount ? (
            <ul className="space-y-1.5" aria-label={`Event đã tạo trong ${meeting.title}`}>
              {meeting.events.map((ev) => (
                <EventRow key={ev.id} event={ev} />
              ))}
            </ul>
          ) : (
            <p className="rounded-xl bg-base-200 py-3 text-center text-sm text-base-content/60">
              Cuộc họp này chưa có event nào được tạo.
            </p>
          )}
          <div className="mt-3 flex justify-end">
            <Link to={`/meeting/${meeting.id}`} className="btn btn-outline btn-primary btn-sm rounded-full">
              Mở lại cuộc họp →
            </Link>
          </div>
        </div>
      )}
    </article>
  );
}
