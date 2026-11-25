import { useMemo, useState } from "react";
import {
  Calendar as CalendarIcon, CheckCircle2, ChevronLeft, ChevronRight,
  Clock, ExternalLink, FolderKanban, List, Plus, Grid,
} from "lucide-react";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { tn } from "../../i18n/I18nProvider";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function toLocalDateKey(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatTimeShort(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatFullDateTime(isoString) {
  if (!isoString) return i18nT("Not set");
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return i18nT("Invalid date");
  return d.toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" });
}

function buildMonthGrid(year, monthIndex) {
  const firstOfMonth = new Date(year, monthIndex, 1);
  // Convert Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex, 1 - startOffset);
  const cells = [];
  const pad = (n) => String(n).padStart(2, "0");
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    cells.push({
      key,
      date: d,
      dayNumber: d.getDate(),
      inCurrentMonth: d.getMonth() === monthIndex,
    });
  }
  return cells;
}

function DraftApproval({ item, onApprove, saving }) {
  const t = useT();
  const proposal = item.raw.draft.proposal;
  if (proposal.status !== "ready") {
    return <span>{t("Needs clarification:")} {(proposal.missing_fields || []).join(", ")}</span>;
  }
  return <button type="button" onClick={() => onApprove?.(item.raw)} disabled={Boolean(saving)}
    className="approve-button">{t("Approve and schedule")}</button>;
}

export default function ScheduleCalendar({
  events = [],
  tasks = [],
  projectsById = {},
  query = "",
  onQueryChange,
  onOpenNewEvent,
  onOpenNewTask,
  onToggleEventStatus,
  onToggleTaskStatus,
  onOpenRecording,
  onApproveDraft,
  savingDraft,
}) {
  const t = useT();
  const todayKey = useMemo(() => toLocalDateKey(new Date().toISOString()), []);
  const now = new Date();
  const [cursor, setCursor] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [viewMode, setViewMode] = useState("calendar"); // "calendar" | "list"
  const [showEvents, setShowEvents] = useState(true);
  const [showTasks, setShowTasks] = useState(true);
  const [showApprovedMarkers, setShowApprovedMarkers] = useState(true);

  const q = query.trim().toLowerCase();

  // Combine Scheduled Events + Approved Tasks into unified calendar entries
  const calendarEntries = useMemo(() => {
    const entries = [];

    if (showEvents) {
      for (const ev of events) {
        if (ev.status === "cancelled" && !q) continue;
        const projName = ev.projectId ? projectsById[ev.projectId]?.name || "" : "";
        const hay = `${ev.title || ""} ${ev.location || ""} ${(ev.participants || []).join(" ")} ${projName}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        const dateKey = toLocalDateKey(ev.start);
        if (!dateKey) continue;
        entries.push({
          uid: `event-${ev.id}`,
          kind: "event",
          dateKey,
          sortTime: Date.parse(ev.start) || 0,
          timeLabel: `${formatTimeShort(ev.start)}–${formatTimeShort(ev.end)}`,
          title: ev.status === "draft" ? `${t("Calendar draft")} · ${ev.title}` : ev.title,
          status: ev.status || "scheduled",
          projectId: ev.projectId || null,
          projectName: projName,
          approvedAt: ev.createdAt || ev.updatedAt || null,
          raw: ev,
        });
      }
    }

    if (showTasks) {
      for (const task of tasks) {
        if (task.status === "cancelled" && !q) continue;
        const projName = task.projectId ? projectsById[task.projectId]?.name || "" : "";
        const hay = `${task.title || ""} ${task.owner || ""} ${task.description || ""} ${projName}`.toLowerCase();
        if (q && !hay.includes(q)) continue;

        const dueKey = toLocalDateKey(task.deadline);
        const approvedKey = toLocalDateKey(task.createdAt || task.updatedAt);

        if (dueKey) {
          entries.push({
            uid: `task-due-${task.id}`,
            kind: "task_due",
            dateKey: dueKey,
            sortTime: Date.parse(task.deadline) || 0,
            timeLabel: formatTimeShort(task.deadline),
            title: task.title,
            owner: task.owner || null,
            status: task.status || "open",
            projectId: task.projectId || null,
            projectName: projName,
            approvedAt: task.createdAt || null,
            deadline: task.deadline,
            raw: task,
          });
          if (showApprovedMarkers && approvedKey && approvedKey !== dueKey) {
            entries.push({
              uid: `task-approved-${task.id}`,
              kind: "task_approved",
              dateKey: approvedKey,
              sortTime: Date.parse(task.createdAt) || 0,
              timeLabel: formatTimeShort(task.createdAt),
              title: task.title,
              owner: task.owner || null,
              status: task.status || "open",
              projectId: task.projectId || null,
              projectName: projName,
              approvedAt: task.createdAt || null,
              deadline: task.deadline,
              raw: task,
            });
          }
        } else if (approvedKey) {
          // Tasks without a deadline still show up on the exact date they were approved!
          entries.push({
            uid: `task-nodue-${task.id}`,
            kind: "task_approved",
            dateKey: approvedKey,
            sortTime: Date.parse(task.createdAt || task.updatedAt) || 0,
            timeLabel: formatTimeShort(task.createdAt),
            title: task.title,
            owner: task.owner || null,
            status: task.status || "open",
            projectId: task.projectId || null,
            projectName: projName,
            approvedAt: task.createdAt || task.updatedAt || null,
            deadline: null,
            raw: task,
          });
        }
      }
    }

    entries.sort((a, b) => a.sortTime - b.sortTime);
    return entries;
  }, [events, tasks, projectsById, q, showEvents, showTasks, showApprovedMarkers, t]);

  const entriesByDate = useMemo(() => {
    const map = new Map();
    for (const item of calendarEntries) {
      if (!map.has(item.dateKey)) map.set(item.dateKey, []);
      map.get(item.dateKey).push(item);
    }
    return map;
  }, [calendarEntries]);

  const cells = useMemo(
    () => buildMonthGrid(cursor.year, cursor.month),
    [cursor.year, cursor.month],
  );

  const monthLabel = new Date(cursor.year, cursor.month, 1).toLocaleString(uiLocale(), {
    month: "long",
    year: "numeric",
  });

  const stepMonth = (delta) => {
    setCursor((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  };

  const jumpToday = () => {
    const t = new Date();
    setCursor({ year: t.getFullYear(), month: t.getMonth() });
    setSelectedDateKey(toLocalDateKey(t.toISOString()));
  };

  const selectedDayEntries = entriesByDate.get(selectedDateKey) || [];
  const scheduledEventsCount = events.filter((e) => e.status === "scheduled").length;
  const activeTasksOnCalendar = tasks.filter((t) => t.status !== "cancelled").length;

  return (
    <div className="space-y-5">
      <section className="status-strip">
        <div className="status-intro">
          <span className={`live-pulse ${scheduledEventsCount || activeTasksOnCalendar ? "" : "offline"}`} />
          <div>
            <strong>
              {tn(scheduledEventsCount, "{count} scheduled event", "{count} scheduled events")} · {tn(activeTasksOnCalendar, "{count} approved task", "{count} approved tasks")}
            </strong>
            <span>
              {t("Interactive calendar unifying meeting events, task deadlines, and approval dates across your projects")}
            </span>
          </div>
        </div>
        <div className="status-metric">
          <span>{t("EVENTS")}</span>
          <strong>{scheduledEventsCount}</strong>
        </div>
        <div className="status-metric">
          <span>{t("TASKS ON CALENDAR")}</span>
          <strong>{activeTasksOnCalendar}</strong>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <button
            type="button"
            className="cancel-button"
            onClick={() => onOpenNewTask?.(selectedDateKey)}
          >
            <Plus size={13} /> {t("Add task")}
          </button>
          <button
            type="button"
            className="approve-button"
            onClick={() => onOpenNewEvent?.(selectedDateKey)}
          >
            <Plus size={13} /> {t("Schedule event")}
          </button>
        </div>
      </section>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => stepMonth(-1)}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
            aria-label={t("Previous month")}
          >
            <ChevronLeft size={16} />
          </button>
          <h2 className="min-w-[155px] text-center text-base font-bold text-slate-900">
            {monthLabel}
          </h2>
          <button
            type="button"
            onClick={() => stepMonth(1)}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
            aria-label={t("Next month")}
          >
            <ChevronRight size={16} />
          </button>
          <button
            type="button"
            onClick={jumpToday}
            className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {t("Today")}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={showEvents}
              onChange={(e) => setShowEvents(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-500" /> {t("Events")}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={showTasks}
              onChange={(e) => setShowTasks(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-indigo-500" /> {t("Task deadlines")}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={showApprovedMarkers}
              onChange={(e) => setShowApprovedMarkers(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500" /> {t("Approved-on date")}
          </label>

          <input
            value={query}
            onChange={(e) => onQueryChange?.(e.target.value)}
            placeholder={t("Filter calendar…")}
            className="h-8 rounded-lg border border-slate-200 px-2.5 text-xs text-slate-800"
          />

          <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("calendar")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === "calendar" ? "bg-indigo-600 text-white" : "text-slate-600"
              }`}
            >
              <Grid size={13} /> {t("Calendar")}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === "list" ? "bg-indigo-600 text-white" : "text-slate-600"
              }`}
            >
              <List size={13} /> {t("Agenda")}
            </button>
          </div>
        </div>
      </div>

      {viewMode === "calendar" ? (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* 7-Column Month Grid */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm xl:col-span-8">
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
              {WEEKDAYS.map((day) => (
                <div
                  key={day}
                  className="py-2.5 text-center text-[11px] font-bold uppercase tracking-wider text-slate-500"
                >
                  {i18nT(day)}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7">
              {cells.map((cell) => {
                const dayItems = entriesByDate.get(cell.key) || [];
                const isToday = cell.key === todayKey;
                const isSelected = cell.key === selectedDateKey;

                return (
                  <button
                    key={cell.key}
                    type="button"
                    onClick={() => setSelectedDateKey(cell.key)}
                    className={`min-h-[108px] border-b border-r border-slate-100 p-1.5 text-left align-top transition flex flex-col ${
                      !cell.inCurrentMonth ? "bg-slate-50/60 text-slate-400" : "bg-white text-slate-800"
                    } ${isSelected ? "ring-2 ring-inset ring-indigo-500 bg-indigo-50/25" : "hover:bg-slate-50"}`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className={`inline-grid h-6 w-6 place-items-center rounded-full text-xs font-bold ${
                          isToday
                            ? "bg-indigo-600 text-white"
                            : isSelected
                              ? "bg-indigo-100 text-indigo-800"
                              : ""
                        }`}
                      >
                        {cell.dayNumber}
                      </span>
                      {dayItems.length > 0 && (
                        <span className="text-[10px] font-semibold text-slate-400">
                          {dayItems.length}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 w-full space-y-1">
                      {dayItems.slice(0, 3).map((item) => {
                        let pillStyle = "bg-sky-100 text-sky-900 border-sky-200";
                        let prefix = "";
                        if (item.status === "draft") {
                          pillStyle = "border-dashed border-indigo-200 bg-indigo-50 text-indigo-800";
                        } else if (item.kind === "task_due") {
                          pillStyle =
                            item.status === "completed"
                              ? "bg-emerald-100 text-emerald-900 border-emerald-200 line-through"
                              : "bg-indigo-100 text-indigo-900 border-indigo-200";
                          prefix = item.status === "completed" ? "✓ " : "⏰ ";
                        } else if (item.kind === "task_approved") {
                          pillStyle = "bg-amber-50 text-amber-900 border-amber-200";
                          prefix = "📌 ";
                        }
                        return (
                          <div
                            key={item.uid}
                            className={`truncate rounded border px-1.5 py-0.5 text-[10px] font-semibold ${pillStyle}`}
                            title={`${item.title}${item.projectName ? ` (${item.projectName})` : ""}`}
                          >
                            {prefix}
                            {item.timeLabel && item.kind !== "task_approved" ? `${item.timeLabel} ` : ""}
                            {item.title}
                          </div>
                        );
                      })}
                      {dayItems.length > 3 && (
                        <div className="px-1 text-[10px] font-semibold text-indigo-600">
                          +{dayItems.length - 3} {t("more")}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Day Inspector */}
          <aside className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm xl:col-span-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                  {t("Selected Date")}
                </span>
                <h3 className="text-base font-bold text-slate-900">
                  {new Date(`${selectedDateKey}T00:00:00`).toLocaleDateString(uiLocale(), {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </h3>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenNewTask?.(selectedDateKey)}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  title={t("Add task due on this date")}
                >
                  {t("+ Task")}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenNewEvent?.(selectedDateKey)}
                  className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                  title={t("Schedule event on this date")}
                >
                  {t("+ Event")}
                </button>
              </div>
            </div>

            {selectedDayEntries.length > 0 ? (
              <div className="mt-4 space-y-3">
                {selectedDayEntries.map((item) => (
                  <div
                    key={item.uid}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          item.kind === "event"
                            ? "bg-sky-100 text-sky-800"
                            : item.kind === "task_due"
                              ? item.status === "completed"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-indigo-100 text-indigo-800"
                              : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {item.kind === "event"
                          ? item.status === "draft" ? t("Calendar draft") : i18nT("EVENT · {status}", { status: item.status })
                          : item.kind === "task_due"
                            ? i18nT("TASK DUE · {status}", { status: item.status })
                            : item.deadline
                              ? i18nT("APPROVED ON THIS DAY")
                              : i18nT("APPROVED TASK · {status}", { status: item.status })}
                      </span>
                      {item.projectName && (
                        <span className="inline-flex items-center gap-1 rounded bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-800">
                          <FolderKanban size={10} /> {item.projectName}
                        </span>
                      )}
                    </div>

                    <h4 className="mt-2 text-sm font-bold text-slate-900">{item.title}</h4>

                    {item.kind === "event" ? (
                      <div className="mt-1.5 space-y-1 text-[11px] text-slate-600">
                        <div className="flex items-center gap-1">
                          <Clock size={12} className="text-sky-600" />
                          <span>
                            {formatFullDateTime(item.raw.start)} → {formatTimeShort(item.raw.end)}
                          </span>
                        </div>
                        {item.raw.participants?.length > 0 && (
                          <div>{t("Participants:")} {item.raw.participants.join(", ")}</div>
                        )}
                        {item.approvedAt && (
                          <div className="text-slate-400">
                            {t("Approved:")} {formatFullDateTime(item.approvedAt)}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-1.5 space-y-1 text-[11px] text-slate-600">
                        <div>
                          <strong>{t("Assignee:")}</strong> {item.owner || i18nT("Unassigned")}
                        </div>
                        <div>
                          <strong>{t("Due deadline:")}</strong>{" "}
                          {item.deadline ? formatFullDateTime(item.deadline) : i18nT("No deadline set")}
                        </div>
                        {item.approvedAt && (
                          <div className="text-slate-500">
                            <strong>{t("Approved on:")}</strong> {formatFullDateTime(item.approvedAt)}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap justify-end gap-1.5 border-t border-slate-200/70 pt-2">
                      {item.raw.sourceMediaId && (
                        <button
                          type="button"
                          onClick={() => onOpenRecording?.(item.raw.sourceMediaId)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <ExternalLink size={11} /> {t("Recording")}
                        </button>
                      )}
                      {item.kind === "event" ? (
                        item.status === "draft" ? (
                          <DraftApproval item={item} onApprove={onApproveDraft} saving={savingDraft} />
                        ) : item.raw.canManage !== false && (
                          item.status === "scheduled" ? (
                            <button
                              type="button"
                              onClick={() => onToggleEventStatus?.(item.raw, "cancelled")}
                              className="rounded border border-rose-200 bg-white px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50"
                            >
                              {t("Cancel")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onToggleEventStatus?.(item.raw, "scheduled")}
                              className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white"
                            >
                              {t("Restore")}
                            </button>
                          )
                        )
                      ) : item.status !== "completed" ? (
                        <button
                          type="button"
                          onClick={() => onToggleTaskStatus?.(item.raw, "completed")}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                        >
                          <CheckCircle2 size={11} /> {t("Mark done")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onToggleTaskStatus?.(item.raw, "open")}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700"
                        >
                          {t("Reopen")}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-6 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-6 text-center">
                <CalendarIcon size={24} className="mx-auto text-slate-400" />
                <p className="mt-2 text-xs font-semibold text-slate-700">
                  {t("No events or tasks on this date")}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {t("Click another highlighted day on the calendar or schedule a new item directly for")} {selectedDateKey}.
                </p>
              </div>
            )}
          </aside>
        </div>
      ) : (
        /* Agenda List View */
        <div className="proposal-grid">
          {calendarEntries.map((item) => (
            <article key={item.uid} className={`proposal-card ${item.status === "draft" ? "" : "approved"}`}>
              <div className="proposal-topline">
                <span className={`type-pill ${item.kind === "event" ? "blue" : "purple"}`}>
                  {item.kind === "event" ? item.status === "draft" ? t("Calendar draft") : i18nT("SCHEDULED EVENT") : i18nT("TASK · {value}", { value: (item.status || "open").toUpperCase() })}
                </span>
                {item.projectName && (
                  <span className="type-pill orange">{item.projectName}</span>
                )}
              </div>
              <h3>{item.title}</h3>
              <p className="proposal-detail">
                {item.kind === "event"
                  ? `${formatFullDateTime(item.raw.start)} → ${formatFullDateTime(item.raw.end)}`
                  : i18nT("Due: {value} · Assignee: {value2}", { value: item.deadline ? formatFullDateTime(item.deadline) : i18nT("No deadline"), value2: item.owner || i18nT("Unassigned") })}
              </p>
              <div className="proposal-meta">
                {item.status === "draft"
                  ? <DraftApproval item={item} onApprove={onApproveDraft} saving={savingDraft} />
                  : <span>{t("Approved:")} {formatFullDateTime(item.approvedAt)}</span>}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
