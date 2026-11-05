// Hàm định dạng thời gian / ngày / dung lượng dùng chung cho UI.

const pad = (n) => String(n).padStart(2, "0");

const WEEKDAY_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const WEEKDAY_LONG = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

/** Giây → "04:12" hoặc "1:02:03". */
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/** Date → "2026-11-06" theo giờ địa phương. */
export function toISODate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "2026-11-06" → Date (giờ địa phương, 00:00). */
export function parseISODate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** → "06/11" */
export function formatDayMonth(value) {
  const date = typeof value === "string" && value.length === 10 ? parseISODate(value) : new Date(value);
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
}

/** → "06/11 · 14:00" */
export function formatDateTime(value) {
  const date = new Date(value);
  return `${formatDayMonth(date)} · ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** → "T6, 06/11" */
export function formatWeekdayShort(iso) {
  const date = parseISODate(iso);
  return `${WEEKDAY_SHORT[date.getDay()]}, ${formatDayMonth(date)}`;
}

/** → "Thứ Sáu, 06/11" */
export function formatWeekdayLong(iso) {
  const date = parseISODate(iso);
  return `${WEEKDAY_LONG[date.getDay()]}, ${formatDayMonth(date)}`;
}

/** Nhóm mốc thời gian cho danh sách lịch sử: "today" | "week" | "older". */
export function relativeGroup(value, now = new Date()) {
  const date = new Date(value);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date >= startOfToday) return "today";
  const mondayOffset = (startOfToday.getDay() + 6) % 7;
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfToday.getDate() - mondayOffset);
  return date >= startOfWeek ? "week" : "older";
}

export const GROUP_LABELS = { today: "Hôm nay", week: "Tuần này", older: "Trước đó" };

/** Byte → "12.4 MB" */
export function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** Chuỗi so khớp không phân biệt hoa thường và dấu tiếng Việt. */
export function normalizeText(text = "") {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function matchesQuery(text, query) {
  if (!query.trim()) return true;
  return normalizeText(text).includes(normalizeText(query.trim()));
}
