import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import MonthCalendar from "../components/calendar/MonthCalendar";
import DayEventList from "../components/calendar/DayEventList";
import { EVENT_TYPE_ORDER, EVENT_TYPE_STYLES } from "../components/calendar/eventStyles";
import SearchBar from "../components/common/SearchBar";
import EmptyState from "../components/common/EmptyState";
import { fetchCalendarEvents } from "../mock/mockApi";
import { formatWeekdayLong, matchesQuery, toISODate } from "../lib/format";

/** Khung xương khi đang tải lịch. */
function CalendarSkeleton() {
  return (
    <div className="space-y-2" aria-hidden>
      <div className="skeleton h-5 w-full rounded-lg" />
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 35 }).map((_, i) => (
          <div key={i} className="skeleton h-[52px] rounded-xl sm:h-[96px]" />
        ))}
      </div>
    </div>
  );
}

/** Trang Menu · Lịch / Events (/calendar). Bản đầu chỉ có chế độ xem Tháng. */
export default function CalendarPage() {
  const todayISO = toISODate(new Date());
  const today = new Date();
  const [view, setView] = useState({ year: today.getFullYear(), month: today.getMonth() + 1 });
  const [selectedISO, setSelectedISO] = useState(todayISO);
  const [query, setQuery] = useState("");
  const [data, setData] = useState({ loading: true, error: null, events: [] });

  const load = useCallback(async () => {
    setData((d) => ({ ...d, loading: true, error: null }));
    try {
      const events = await fetchCalendarEvents();
      setData({ loading: false, error: null, events });
    } catch {
      setData({ loading: false, error: "Không tải được lịch. Vui lòng thử lại.", events: [] });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const shiftMonth = (delta) => {
    setView(({ year, month }) => {
      const d = new Date(year, month - 1 + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() + 1 };
    });
  };

  const goToday = () => {
    setView({ year: today.getFullYear(), month: today.getMonth() + 1 });
    setSelectedISO(todayISO);
  };

  const visibleEvents = useMemo(
    () => data.events.filter((ev) => matchesQuery(ev.title, query)),
    [data.events, query]
  );

  const dayEvents = useMemo(
    () => visibleEvents.filter((ev) => ev.date === selectedISO).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "")),
    [visibleEvents, selectedISO]
  );

  const searchResults = useMemo(
    () => (query.trim() ? [...visibleEvents].sort((a, b) => a.date.localeCompare(b.date)) : []),
    [visibleEvents, query]
  );

  return (
    <div className="mx-auto max-w-6xl p-4 lg:p-6">
      <h1 className="sr-only">Lịch / Events</h1>

      <section className="rounded-2xl border border-base-300 bg-base-100 p-3 shadow-sm sm:p-4">
        {/* Thanh điều khiển lịch */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => shiftMonth(-1)} aria-label="Tháng trước" className="btn btn-ghost btn-circle btn-sm">
              <ChevronLeft size={18} aria-hidden />
            </button>
            <h2 className="min-w-[128px] text-center text-lg font-semibold" aria-live="polite">
              Tháng {view.month}/{view.year}
            </h2>
            <button type="button" onClick={() => shiftMonth(1)} aria-label="Tháng sau" className="btn btn-ghost btn-circle btn-sm">
              <ChevronRight size={18} aria-hidden />
            </button>
          </div>
          <button type="button" onClick={goToday} className="btn btn-outline btn-primary btn-sm rounded-full">
            Hôm nay
          </button>

          <div className="join ml-auto" role="group" aria-label="Chế độ xem">
            <button type="button" aria-pressed="true" className="btn join-item btn-sm border-0 bg-primary text-primary-content hover:bg-primary-400">
              Tháng
            </button>
            <button
              type="button"
              disabled
              title="Sẽ có ở giai đoạn sau"
              className="btn join-item btn-sm border-base-300 bg-base-100"
            >
              Tuần
            </button>
          </div>

          <SearchBar value={query} onChange={setQuery} placeholder="Tìm sự kiện…" label="Tìm sự kiện theo tên" className="w-full sm:w-56" />
        </div>

        {data.loading ? (
          <CalendarSkeleton />
        ) : data.error ? (
          <EmptyState
            tone="error"
            icon={AlertTriangle}
            title="Đã có lỗi xảy ra"
            description={data.error}
            action={
              <button type="button" onClick={load} className="btn btn-primary btn-sm rounded-full">
                <RefreshCw size={14} aria-hidden /> Thử lại
              </button>
            }
          />
        ) : (
          <MonthCalendar
            size="full"
            year={view.year}
            month={view.month}
            events={visibleEvents}
            todayISO={todayISO}
            selectedISO={selectedISO}
            onSelectDate={setSelectedISO}
          />
        )}

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/60">
          {EVENT_TYPE_ORDER.map((type) => (
            <span key={type} className="flex items-center gap-1.5">
              <span className={`inline-block h-2.5 w-2.5 rounded-full ${EVENT_TYPE_STYLES[type].dot}`} aria-hidden />
              {EVENT_TYPE_STYLES[type].label}
            </span>
          ))}
        </div>
      </section>

      {!data.loading && !data.error && (
        <section className="mt-4 rounded-2xl border border-base-300 bg-base-100 p-3 shadow-sm sm:p-4">
          {query.trim() ? (
            <DayEventList
              showDate
              title={`Kết quả cho “${query.trim()}” — ${searchResults.length} sự kiện`}
              events={searchResults}
              emptyText="Không tìm thấy sự kiện nào phù hợp"
            />
          ) : (
            <DayEventList title={`${formatWeekdayLong(selectedISO)} — ${dayEvents.length} sự kiện`} events={dayEvents} />
          )}
        </section>
      )}
    </div>
  );
}
