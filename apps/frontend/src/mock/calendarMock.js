// Mock calendar data — tháng 11/2026 của developer@meeting.ai
// TODO: nối API thật từ Team 3 Workspace

export const calendarMock = {
  user: "developer@meeting.ai",
  year: 2026,
  month: 11, // tháng 11
  today: 5,  // ngày hiện tại trong tháng
  events: [
    // Sự kiện cũ (đỏ) — đã có sẵn trong lịch cá nhân
    {
      id: "e1",
      day: 3,
      title: "Lab thực hành",
      shortLabel: "LAB",
      type: "existing", // 🔴
      timeRange: "08:00–10:00",
    },
    {
      id: "e2",
      day: 4,
      title: "Sinh hoạt lớp",
      shortLabel: "SHL",
      type: "existing", // 🔴
      timeRange: "13:00–15:00",
    },
    {
      id: "e3",
      day: 6,
      title: "Giảng viên hướng dẫn",
      shortLabel: "GTV",
      type: "existing", // 🔴
      timeRange: "09:00–10:30",
    },
    {
      id: "e4",
      day: 13,
      title: "Giảng viên hướng dẫn",
      shortLabel: "GTV",
      type: "existing", // 🔴
      timeRange: "09:00–10:30",
    },
    // Sự kiện AI đã duyệt (xanh lá) — approved proposals
    {
      id: "e5",
      day: 7,
      title: "Hoàn thiện báo cáo BE",
      shortLabel: "BE",
      type: "approved", // 🟢
      timeRange: null,
      tag: "AI",
    },
    // AI event preview (xanh lam nhấp nháy) — đang đề xuất chưa duyệt
    {
      id: "e6",
      day: 5,
      title: "Họp review sprint",
      shortLabel: "HOP",
      type: "preview", // 🔵 nhấp nháy
      timeRange: "14:00–15:00",
      tag: "AI",
      proposalId: "p2", // liên kết với proposal
    },
  ],
};
