import { useMemo } from "react";
import { EVENT_TYPE_STYLES } from "./eventStyles";

const WEEKDAY_LABELS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const pad = (n) => String(n).padStart(2, "0");

/**
 * MonthCalendar — lưới lịch tháng (tuần bắt đầu thứ Hai).
 * size "compact": ô vuông + chấm màu (tab Lịch trong AI Panel).
 * size "full": ô cao, hiện tên event (trang Lịch / Events); dưới 640px tự về dạng chấm.
 *
 * @param {{
 *   year: number, month: number,            // month: 1–12
 *   events: Array<{ id: string, date: string, title: string, type: string, start?: string }>,
 *   todayISO: string, selectedISO?: string, highlightISO?: string,
 *   onSelectDate?: (iso: string) => void,
 *   size?: "compact" | "full",
 * }} props
 */
export default function MonthCalendar({
  year,
  month,
  events = [],
  todayISO,
  selectedISO = null,
  highlightISO = null,
  onSelectDate,
  size = "compact",
}) {
  const isFull = size === "full";
  const startOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();

  const eventsByDate = useMemo(() => {
    const map = {};
    events.forEach((ev) => {
      (map[ev.date] ??= []).push(ev);
    });
    Object.values(map).forEach((list) => list.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "")));
    return map;
  }, [events]);

  return (
    <div>
      <div className="mb-1 grid grid-cols-7" aria-hidden>
        {WEEKDAY_LABELS.map((d) => (
          <div key={d} className="py-1 text-center text-xs font-semibold text-base-content/50">
            {d}
          </div>
        ))}
      </div>

      <div className={`grid grid-cols-7 ${isFull ? "gap-1" : "gap-0.5"}`}>
        {Array.from({ length: startOffset }).map((_, i) => (
          <div key={`empty-${i}`} />
        ))}

        {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
          const iso = `${year}-${pad(month)}-${pad(day)}`;
          const dayEvents = eventsByDate[iso] ?? [];
          const isToday = iso === todayISO;
          const isSelected = iso === selectedISO;
          const isHighlighted = iso === highlightISO;
          const label = `Ngày ${day} tháng ${month}${isToday ? ", hôm nay" : ""}${
            dayEvents.length ? `, ${dayEvents.length} sự kiện` : ""
          }`;

          if (!isFull) {
            return (
              <button
                key={iso}
                type="button"
                onClick={() => onSelectDate?.(iso)}
                aria-label={label}
                aria-pressed={isSelected}
                className={[
                  "flex aspect-square flex-col items-center justify-start rounded-lg pt-1 text-xs outline-none transition-colors duration-150",
                  "focus-visible:ring-2 focus-visible:ring-primary-300",
                  isToday
                    ? "bg-primary font-bold text-primary-content hover:bg-primary-400"
                    : isSelected
                    ? "bg-primary-50 text-base-content"
                    : "bg-base-100 text-base-content hover:bg-primary-50",
                  isHighlighted ? "ring-2 ring-primary ring-offset-1" : "",
                ].join(" ")}
              >
                <span>{day}</span>
                {dayEvents.length > 0 && (
                  <span className="mt-0.5 flex flex-wrap justify-center gap-0.5">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <span key={ev.id} className={`h-1.5 w-1.5 rounded-full ${EVENT_TYPE_STYLES[ev.type]?.dot ?? "bg-base-300"}`} />
                    ))}
                  </span>
                )}
              </button>
            );
          }

          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDate?.(iso)}
              aria-label={label}
              aria-pressed={isSelected}
              className={[
                "flex min-h-[52px] flex-col items-stretch gap-1 rounded-xl border p-1 text-left outline-none transition-colors duration-150 sm:min-h-[96px] sm:p-1.5",
                "focus-visible:ring-2 focus-visible:ring-primary-300",
                isSelected ? "border-primary bg-primary-50" : "border-base-300 bg-base-100 hover:bg-primary-50",
                isHighlighted ? "ring-2 ring-primary ring-offset-1" : "",
              ].join(" ")}
            >
              <span
                className={[
                  "grid h-6 w-6 place-items-center self-center rounded-full text-xs sm:self-start",
                  isToday ? "bg-primary font-bold text-primary-content" : "text-base-content",
                ].join(" ")}
              >
                {day}
              </span>

              {/* < 640px: chấm màu */}
              {dayEvents.length > 0 && (
                <span className="flex flex-wrap justify-center gap-0.5 sm:hidden">
                  {dayEvents.slice(0, 3).map((ev) => (
                    <span key={ev.id} className={`h-1.5 w-1.5 rounded-full ${EVENT_TYPE_STYLES[ev.type]?.dot ?? "bg-base-300"}`} />
                  ))}
                </span>
              )}

              {/* ≥ 640px: tên event */}
              <span className="hidden flex-col gap-0.5 sm:flex">
                {dayEvents.slice(0, 2).map((ev) => (
                  <span
                    key={ev.id}
                    className={`truncate rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-tight ${
                      EVENT_TYPE_STYLES[ev.type]?.chip ?? ""
                    }`}
                  >
                    {ev.start && <span className="mr-1 tabular-nums opacity-70">{ev.start}</span>}
                    {ev.title}
                  </span>
                ))}
                {dayEvents.length > 2 && (
                  <span className="px-1 text-[11px] text-base-content/60">+{dayEvents.length - 2} sự kiện</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
