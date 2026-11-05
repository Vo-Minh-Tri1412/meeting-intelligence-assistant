import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { calendarMock } from "../../mock/calendarMock";
import MonthCalendar from "../calendar/MonthCalendar";
import DayEventList from "../calendar/DayEventList";
import { EVENT_TYPE_ORDER, EVENT_TYPE_STYLES } from "../calendar/eventStyles";
import { formatWeekdayLong, parseISODate, toISODate } from "../../lib/format";

/**
 * PersonalCalendar — tab lịch cá nhân theo tháng trong AI Panel.
 *
 * @param {{ highlightISO?: string | null, onSelectDate?: (iso: string) => void }} props
 *   highlightISO — ngày của event đang xét khi bấm "Xem lịch" từ Proposals
 */
export default function PersonalCalendar({ highlightISO = null, onSelectDate }) {
  const todayISO = toISODate(new Date());
  const initial = parseISODate(highlightISO ?? todayISO);
  const [view, setView] = useState({ year: initial.getFullYear(), month: initial.getMonth() + 1 });
  const [selectedISO, setSelectedISO] = useState(highlightISO);

  // "Xem lịch" → nhảy tới tháng của ngày đang xét
  useEffect(() => {
    if (!highlightISO) return;
    const d = parseISODate(highlightISO);
    setView({ year: d.getFullYear(), month: d.getMonth() + 1 });
    setSelectedISO(highlightISO);
  }, [highlightISO]);

  const shiftMonth = (delta) => {
    setView(({ year, month }) => {
      const d = new Date(year, month - 1 + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() + 1 };
    });
  };

  const selectedEvents = useMemo(
    () => calendarMock.events.filter((ev) => ev.date === selectedISO),
    [selectedISO]
  );

  const handleSelect = (iso) => {
    setSelectedISO(iso);
    onSelectDate?.(iso);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-base-300 bg-base-100 px-3 py-2">
        <button type="button" aria-label="Tháng trước" onClick={() => shiftMonth(-1)} className="btn btn-ghost btn-xs btn-circle">
          <ChevronLeft size={14} aria-hidden />
        </button>
        <span className="text-sm font-semibold text-base-content" aria-live="polite">
          Tháng {view.month}/{view.year}
        </span>
        <button type="button" aria-label="Tháng sau" onClick={() => shiftMonth(1)} className="btn btn-ghost btn-xs btn-circle">
          <ChevronRight size={14} aria-hidden />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto bg-base-200 p-2">
        <MonthCalendar
          year={view.year}
          month={view.month}
          events={calendarMock.events}
          todayISO={todayISO}
          selectedISO={selectedISO}
          highlightISO={highlightISO}
          onSelectDate={handleSelect}
          size="compact"
        />

        {selectedISO && (
          <div className="mt-3">
            <DayEventList
              compact
              title={`${formatWeekdayLong(selectedISO)} — ${selectedEvents.length} sự kiện`}
              events={selectedEvents}
              emptyText="Không có sự kiện"
            />
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap gap-x-3 gap-y-1 border-t border-base-300 bg-base-100 px-3 py-1.5 text-xs text-base-content/60">
        {EVENT_TYPE_ORDER.map((type) => (
          <span key={type} className="flex items-center gap-1">
            <span className={`inline-block h-2 w-2 rounded-full ${EVENT_TYPE_STYLES[type].dot}`} aria-hidden />
            {EVENT_TYPE_STYLES[type].label}
          </span>
        ))}
      </div>
    </div>
  );
}
