// Mock event trên lịch cá nhân, kèm nguồn (cuộc họp / media) nếu do AI tạo.
// TODO: nối API thật từ Team 3 Workspace

/**
 * type: "existing" (🔴 có sẵn) | "approved" (🟢 AI đã duyệt) | "preview" (🔵 AI đề xuất, chưa duyệt)
 * start/end: "HH:mm" hoặc null (task chỉ có hạn chót)
 * source: { kind: "meeting" | "media", id, title } | null
 */
export const calendarEventsMock = [
  { id: "e01", date: "2026-10-27", title: "Lab thực hành", start: "08:00", end: "10:00", type: "existing", source: null },
  {
    id: "e02", date: "2026-10-31", title: "Họp thống nhất contract", start: "20:00", end: "21:00", type: "approved",
    source: { kind: "meeting", id: "mtg-008", title: "Họp nhóm tuần 8" },
  },
  {
    id: "e03", date: "2026-11-02", title: "Chuẩn bị slide demo", start: null, end: null, type: "approved",
    source: { kind: "media", id: "med-002", title: "Họp nhóm tuần 8" },
  },
  { id: "e04", date: "2026-11-03", title: "Lab thực hành", start: "08:00", end: "10:00", type: "existing", source: null },
  { id: "e05", date: "2026-11-04", title: "Sinh hoạt lớp", start: "13:00", end: "15:00", type: "existing", source: null },
  {
    id: "e06", date: "2026-11-04", title: "Họp review sprint", start: "14:00", end: "15:00", type: "preview",
    proposalId: "p2", source: { kind: "meeting", id: "mtg-011", title: "Review sprint 3" },
  },
  { id: "e07", date: "2026-11-06", title: "Gặp giảng viên hướng dẫn", start: "09:00", end: "10:30", type: "existing", source: null },
  { id: "e09", date: "2026-11-06", title: "Sinh hoạt lớp", start: "18:00", end: "19:30", type: "existing", source: null },
  {
    id: "e10", date: "2026-11-06", title: "Hoàn thiện báo cáo BE", start: null, end: null, type: "approved",
    source: { kind: "meeting", id: "mtg-011", title: "Review sprint 3" },
  },
  {
    id: "e11", date: "2026-11-09", title: "Chuẩn bị dữ liệu thử ASR", start: null, end: null, type: "approved",
    source: { kind: "meeting", id: "mtg-012", title: "Họp nhóm tuần 9" },
  },
  {
    id: "e12", date: "2026-11-10", title: "Viết tài liệu API", start: null, end: null, type: "approved",
    source: { kind: "meeting", id: "mtg-011", title: "Review sprint 3" },
  },
  { id: "e13", date: "2026-11-11", title: "Sinh hoạt lớp", start: "13:00", end: "15:00", type: "existing", source: null },
  {
    id: "e14", date: "2026-11-11", title: "Demo tích hợp 3 module", start: "19:00", end: "21:00", type: "approved",
    source: { kind: "meeting", id: "mtg-012", title: "Họp nhóm tuần 9" },
  },
  { id: "e15", date: "2026-11-13", title: "Gặp giảng viên hướng dẫn", start: "09:00", end: "10:30", type: "existing", source: null },
  { id: "e16", date: "2026-11-20", title: "Nộp báo cáo W3", start: "23:00", end: "23:59", type: "existing", source: null },
  { id: "e17", date: "2026-12-04", title: "Thi giữa kỳ", start: "07:30", end: "09:00", type: "existing", source: null },
];
