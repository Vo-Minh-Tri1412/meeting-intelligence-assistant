import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { calendarMock } from "../../mock/calendarMock";

/** Tên các thứ trong tuần */
const WEEKDAY_LABELS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];

/** Tên tháng tiếng Việt */
const MONTH_NAMES = [
  "", "Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4",
  "Tháng 5", "Tháng 6", "Tháng 7", "Tháng 8",
  "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12",
];

/**
 * PersonalCalendar — tab lịch cá nhân theo tháng.
 *
 * @param {{ highlightDay?: number, onSelectDay?: function }} props
 *   highlightDay — ngày được highlight khi bấm "Xem lịch" từ Proposals
 */
export default function PersonalCalendar({ highlightDay = null, onSelectDay }) {
  const { year, month, today, events } = calendarMock;

  const [selectedDay, setSelectedDay] = useState(null);

  // Ngày đầu tháng là thứ mấy (0=CN → đổi sang 0=T2)
  const firstDow = new Date(year, month - 1, 1).getDay();
  const startOffset = (firstDow + 6) % 7; // 0=T2
  const daysInMonth = new Date(year, month, 0).getDate();

  // Nhóm event theo ngày
  const eventsByDay = {};
  events.forEach((ev) => {
    if (!eventsByDay[ev.day]) eventsByDay[ev.day] = [];
    eventsByDay[ev.day].push(ev);
  });

  const handleDayClick = (day) => {
    setSelectedDay(day);
    onSelectDay?.(day);
  };

  // Events của ngày đang chọn
  const selectedEvents =
    selectedDay != null ? eventsByDay[selectedDay] ?? [] : [];

  return (
    <div className="flex flex-col h-full">
      {/* Header lịch */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-base-300 bg-base-100 shrink-0">
        <button
          aria-label="Tháng trước"
          className="btn btn-ghost btn-xs btn-circle"
        >
          <ChevronLeft size={14} aria-hidden />
        </button>
        <span className="text-sm font-semibold text-base-content">
          {MONTH_NAMES[month]} {year}
        </span>
        <button
          aria-label="Tháng sau"
          className="btn btn-ghost btn-xs btn-circle"
        >
          <ChevronRight size={14} aria-hidden />
        </button>
      </div>

      {/* Lưới lịch */}
      <div className="flex-1 overflow-y-auto bg-base-200 p-2">
        {/* Hàng tên thứ */}
        <div className="grid grid-cols-7 mb-1">
          {WEEKDAY_LABELS.map((d) => (
            <div
              key={d}
              className="text-center text-xs font-semibold text-base-content/50 py-1"
            >
              {d}
            </div>
          ))}
        </div>

        {/* Lưới ngày */}
        <div className="grid grid-cols-7 gap-0.5">
          {/* Ô trống đầu tháng */}
          {Array.from({ length: startOffset }).map((_, i) => (
            <div key={`empty-${i}`} />
          ))}

          {/* Các ngày */}
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
            const dayEvents = eventsByDay[day] ?? [];
            const isToday = day === today;
            const isSelected = day === selectedDay;
            const isHighlighted = day === highlightDay;

            return (
              <button
                key={day}
                onClick={() => handleDayClick(day)}
                aria-label={`Ngày ${day} tháng ${month}`}
                aria-pressed={isSelected}
                className={[
                  "aspect-square rounded-lg flex flex-col items-center justify-start pt-1 text-xs transition-colors duration-150",
                  "hover:bg-primary-50 focus-visible:ring-2 focus-visible:ring-primary-300 outline-none",
                  isToday ? "bg-primary text-primary-content font-bold hover:bg-primary-400" : "bg-base-100 text-base-content",
                  isHighlighted && !isToday ? "ring-2 ring-primary ring-offset-1" : "",
                  isSelected && !isToday ? "bg-primary-50" : "",
                ].join(" ")}
              >
                <span className={isToday ? "rounded-full w-5 h-5 flex items-center justify-center" : ""}>
                  {day}
                </span>

                {/* Chấm màu event */}
                {dayEvents.length > 0 && (
                  <div className="flex gap-0.5 mt-0.5 flex-wrap justify-center">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <EventDot key={ev.id} type={ev.type} />
                    ))}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Danh sách event của ngày đang chọn */}
        {selectedDay != null && (
          <div className="mt-3 space-y-1">
            <p className="text-xs font-semibold text-base-content/60 mb-1">
              Ngày {selectedDay}/{month}/{year}
            </p>
            {selectedEvents.length === 0 ? (
              <p className="text-xs text-base-content/40 text-center py-2">
                Không có sự kiện
              </p>
            ) : (
              selectedEvents.map((ev) => (
                <div
                  key={ev.id}
                  className={[
                    "rounded-xl px-2 py-1.5 text-xs flex items-center gap-1.5",
                    ev.type === "preview"
                      ? "bg-blue-100 text-blue-700 animate-pulse"
                      : ev.type === "approved"
                      ? "bg-success/10 text-success"
                      : "bg-error/10 text-error",
                  ].join(" ")}
                >
                  {ev.timeRange && (
                    <span className="font-mono opacity-70">{ev.timeRange}</span>
                  )}
                  <span className="flex-1 font-medium">{ev.title}</span>
                  {ev.tag && (
                    <span className="badge badge-primary badge-xs">[AI]</span>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Chú thích */}
      <div className="shrink-0 flex gap-3 px-3 py-1.5 border-t border-base-300 bg-base-100 text-xs text-base-content/60">
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-error inline-block" /> Sự kiện cũ
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-success inline-block" /> AI đã duyệt
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-info inline-block" /> Đang đề xuất
        </span>
      </div>
    </div>
  );
}

/** Chấm màu nhỏ theo loại event */
function EventDot({ type }) {
  const colorMap = {
    existing: "bg-error",
    approved: "bg-success",
    preview: "bg-info animate-pulse",
  };
  return (
    <span
      className={`w-1.5 h-1.5 rounded-full ${colorMap[type] ?? "bg-base-300"}`}
      aria-hidden
    />
  );
}
