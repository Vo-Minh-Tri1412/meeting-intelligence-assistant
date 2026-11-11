import { uiLocale } from "../i18n/locale.js";
import { t } from "../i18n/translate.js";
// Shared date, clock, and file-size formatting helpers.

const pad = (n) => String(n).padStart(2, "0");

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Seconds -> "04:12" or "1:02:03". */
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/** Date -> "2026-11-06" in local time. */
export function toISODate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "2026-11-06" -> local Date at 00:00. */
export function parseISODate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** -> "Nov 06" */
export function formatDayMonth(value) {
  const date = typeof value === "string" && value.length === 10 ? parseISODate(value) : new Date(value);
  return date.toLocaleDateString(uiLocale(), { month: "short", day: "2-digit" });
}

/** -> "Nov 06, 14:00" */
export function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t("Unknown date");
  return `${formatDayMonth(date)}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatWeekdayShort(iso) {
  const date = parseISODate(iso);
  return `${WEEKDAY_SHORT[date.getDay()]}, ${formatDayMonth(date)}`;
}

export function formatWeekdayLong(iso) {
  const date = parseISODate(iso);
  return `${WEEKDAY_LONG[date.getDay()]}, ${formatDayMonth(date)}`;
}

/** Relative time bucket: "today" | "week" | "older". */
export function relativeGroup(value, now = new Date()) {
  const date = new Date(value);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date >= startOfToday) return "today";
  const mondayOffset = (startOfToday.getDay() + 6) % 7;
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfToday.getDate() - mondayOffset);
  return date >= startOfWeek ? "week" : "older";
}

export const GROUP_LABELS = { today: "Today", week: "This week", older: "Earlier" };

/** Bytes -> "12.4 MB" */
export function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** Case- and accent-insensitive text normalization for search matching. */
export function normalizeText(text = "") {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0111/g, "d")
    .replace(/\u0110/g, "D")
    .toLowerCase();
}

export function matchesQuery(text, query) {
  if (!query.trim()) return true;
  return normalizeText(text).includes(normalizeText(query.trim()));
}
