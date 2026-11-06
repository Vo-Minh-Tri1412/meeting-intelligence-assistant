// Mock lịch sử: cuộc họp online đã diễn ra + video/audio đã tải lên.
// TODO: nối API thật từ Team 3 Workspace

export const projectsMock = [
  { id: "prj-mia", name: "Meeting Intelligence Assistant" },
  { id: "prj-ct", name: "Môn Tư duy tính toán" },
  { id: "prj-club", name: "CLB Lập trình" },
];

/**
 * Cuộc họp online. `events` là các task/event đã được duyệt trong cuộc họp đó.
 * kind: "task" | "event"; status: "approved" | "edited"
 */
export const meetingsMock = [
  {
    id: "mtg-012",
    title: "Họp nhóm tuần 9",
    projectId: "prj-mia",
    startedAt: "2026-11-06T08:30:00+07:00",
    durationMin: 42,
    participants: 5,
    events: [
      { id: "ev-121", kind: "event", title: "Demo tích hợp 3 module", date: "2026-11-11", time: "19:00", status: "approved" },
      { id: "ev-122", kind: "task", title: "Chuẩn bị dữ liệu thử ASR", owner: "Quân", due: "2026-11-09", status: "edited" },
    ],
  },
  {
    id: "mtg-011",
    title: "Review sprint 3",
    projectId: "prj-mia",
    startedAt: "2026-11-04T09:30:00+07:00",
    durationMin: 55,
    participants: 4,
    events: [
      { id: "ev-111", kind: "task", title: "Hoàn thiện báo cáo BE", owner: "Long", due: "2026-11-06", status: "approved" },
      { id: "ev-112", kind: "event", title: "Họp review sprint", date: "2026-11-04", time: "14:00", status: "approved" },
      { id: "ev-113", kind: "task", title: "Viết tài liệu API", owner: "Thị B", due: "2026-11-10", status: "edited" },
    ],
  },
  {
    id: "mtg-010",
    title: "Chốt đề cương báo cáo W2",
    projectId: "prj-ct",
    startedAt: "2026-11-03T20:00:00+07:00",
    durationMin: 38,
    participants: 6,
    events: [
      { id: "ev-101", kind: "task", title: "Viết phần Workspace & UI", owner: "Thành", due: "2026-11-05", status: "approved" },
    ],
  },
  {
    id: "mtg-009",
    title: "Gặp giảng viên hướng dẫn",
    projectId: "prj-ct",
    startedAt: "2026-11-02T15:00:00+07:00",
    durationMin: 25,
    participants: 3,
    events: [],
  },
  {
    id: "mtg-008",
    title: "Họp nhóm tuần 8",
    projectId: "prj-mia",
    startedAt: "2026-10-30T14:00:00+07:00",
    durationMin: 47,
    participants: 6,
    events: [
      { id: "ev-081", kind: "task", title: "Chuẩn bị slide demo", owner: "Thành", due: "2026-11-02", status: "approved" },
      { id: "ev-082", kind: "event", title: "Họp thống nhất contract", date: "2026-10-31", time: "20:00", status: "approved" },
    ],
  },
  {
    id: "mtg-007",
    title: "Thiết kế API Workspace",
    projectId: "prj-mia",
    startedAt: "2026-10-28T19:30:00+07:00",
    durationMin: 60,
    participants: 2,
    events: [
      { id: "ev-071", kind: "task", title: "Vẽ sơ đồ bảng dữ liệu", owner: "Long", due: "2026-10-30", status: "approved" },
    ],
  },
  {
    id: "mtg-006",
    title: "Thống nhất contract transcript",
    projectId: "prj-mia",
    startedAt: "2026-10-23T20:00:00+07:00",
    durationMin: 35,
    participants: 4,
    events: [
      { id: "ev-061", kind: "task", title: "Xuất JSON Schema transcript", owner: "Tài", due: "2026-10-25", status: "approved" },
      { id: "ev-062", kind: "task", title: "Sinh kiểu TypeScript cho web", owner: "Thành", due: "2026-10-26", status: "edited" },
    ],
  },
  {
    id: "mtg-005",
    title: "Phân công module",
    projectId: "prj-mia",
    startedAt: "2026-10-20T19:00:00+07:00",
    durationMin: 50,
    participants: 6,
    events: [
      { id: "ev-051", kind: "task", title: "Team 1 chọn mô hình ASR", owner: "Quân", due: "2026-10-27", status: "approved" },
      { id: "ev-052", kind: "task", title: "Team 2 thiết kế router", owner: "Trí", due: "2026-10-27", status: "approved" },
      { id: "ev-053", kind: "task", title: "Team 3 dựng khung web", owner: "Long", due: "2026-10-27", status: "approved" },
    ],
  },
  {
    id: "mtg-004",
    title: "Brainstorm ý tưởng",
    projectId: "prj-ct",
    startedAt: "2026-10-16T20:30:00+07:00",
    durationMin: 40,
    participants: 6,
    events: [],
  },
  {
    id: "mtg-003",
    title: "Họp nhóm tuần 6",
    projectId: "prj-ct",
    startedAt: "2026-10-14T14:00:00+07:00",
    durationMin: 30,
    participants: 5,
    events: [
      { id: "ev-031", kind: "event", title: "Nộp đề xuất đề tài", date: "2026-10-15", time: "23:59", status: "approved" },
    ],
  },
  {
    id: "mtg-002",
    title: "Chọn công nghệ",
    projectId: "prj-mia",
    startedAt: "2026-10-12T19:00:00+07:00",
    durationMin: 45,
    participants: 6,
    events: [
      { id: "ev-021", kind: "task", title: "Cài đặt môi trường uv + DVC", owner: "Thiên", due: "2026-10-14", status: "approved" },
    ],
  },
  {
    id: "mtg-001",
    title: "Họp khởi động dự án",
    projectId: "prj-mia",
    startedAt: "2026-10-09T20:00:00+07:00",
    durationMin: 65,
    participants: 6,
    events: [
      { id: "ev-011", kind: "event", title: "Họp nhóm hằng tuần", date: "2026-10-14", time: "14:00", status: "approved" },
      { id: "ev-012", kind: "task", title: "Lập repo GitHub", owner: "Long", due: "2026-10-10", status: "approved" },
    ],
  },
];

/**
 * Video/Audio đã tải lên.
 * kind: "audio" | "video"
 * status: "uploading" | "transcribing" | "analyzing" | "ready" | "failed"
 * src: null → chưa có file thật, trình phát chạy mô phỏng.
 */
export const uploadsMock = [
  {
    id: "med-006",
    title: "Phỏng vấn người dùng #2",
    kind: "audio",
    projectId: "prj-mia",
    uploadedAt: "2026-11-06T10:20:00+07:00",
    durationSec: 1250,
    sizeBytes: 19_800_000,
    status: "uploading",
    progress: 45,
    src: null,
  },
  {
    id: "med-005",
    title: "Seminar Computational Thinking",
    kind: "video",
    projectId: "prj-ct",
    uploadedAt: "2026-11-06T09:02:00+07:00",
    durationSec: 3120,
    sizeBytes: 612_000_000,
    status: "transcribing",
    progress: 30,
    src: null,
  },
  {
    id: "med-004",
    title: "Phỏng vấn người dùng #1",
    kind: "audio",
    projectId: "prj-mia",
    uploadedAt: "2026-11-02T16:30:00+07:00",
    durationSec: 1480,
    sizeBytes: 23_500_000,
    status: "analyzing",
    progress: 60,
    src: null,
  },
  {
    id: "med-003",
    title: "Review sprint 3",
    kind: "video",
    projectId: "prj-mia",
    uploadedAt: "2026-11-04T10:12:00+07:00",
    durationSec: 1960,
    sizeBytes: 388_000_000,
    status: "ready",
    progress: 100,
    src: null,
  },
  {
    id: "med-002",
    title: "Họp nhóm tuần 8",
    kind: "audio",
    projectId: "prj-mia",
    uploadedAt: "2026-10-30T16:40:00+07:00",
    durationSec: 2410,
    sizeBytes: 38_600_000,
    status: "ready",
    progress: 100,
    src: null,
  },
  {
    id: "med-001",
    title: "Buổi demo nội bộ",
    kind: "video",
    projectId: "prj-club",
    uploadedAt: "2026-10-21T21:15:00+07:00",
    durationSec: 900,
    sizeBytes: 140_000_000,
    status: "failed",
    progress: 0,
    errorMessage: "Không giải mã được tệp (định dạng không hỗ trợ).",
    src: null,
  },
];

export function findMeeting(id) {
  return meetingsMock.find((m) => m.id === id) ?? null;
}

export function findProject(id) {
  return projectsMock.find((p) => p.id === id) ?? null;
}
