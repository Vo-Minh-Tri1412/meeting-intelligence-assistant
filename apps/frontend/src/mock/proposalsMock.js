// Mock proposals data — 1 task + 2 events (1 có conflict)
// TODO: nối API thật từ Team 2 ML/LLM

/**
 * @typedef {'task'|'event'} ProposalType
 * @typedef {'pending'|'approved'|'rejected'|'edited'} ProposalStatus
 */

/** @type {Array<Object>} */
export const proposalsMock = [
  {
    id: "p1",
    type: "task",
    status: "pending",
    title: "Hoàn thiện báo cáo BE",
    assignee: "Long",
    deadline: "T6, 07/11",
    evidence: "Anh Long sẽ làm backend, xong trước thứ 6.",
    conflict: null,
  },
  {
    id: "p2",
    type: "event",
    status: "pending",
    title: "Họp review sprint",
    timeRange: "14:00–15:00",
    dateLabel: "T4, 05/11",
    dateISO: "2026-11-05",
    attendees: ["Văn A", "Thị B", "Long"],
    evidence: "Chiều thứ 4 họp lại nhé, từ 2 đến 3 giờ.",
    conflict: {
      title: "Sinh hoạt lớp",
      time: "13:00–15:00",
    },
  },
  {
    id: "p3",
    type: "task",
    status: "pending",
    title: "Viết tài liệu API",
    assignee: "Thị B",
    deadline: "10/11",
    evidence: "Viết tài liệu API cũng cần hoàn thành trước ngày 10.",
    conflict: null,
  },
];

/** @type {Array<Object>} */
export const historyMock = [
  {
    id: "h1",
    action: "approved",
    time: "10:35",
    proposalType: "task",
    title: "Hoàn thiện báo cáo BE",
    detail: "Long · T6 07/11",
  },
  {
    id: "h2",
    action: "rejected",
    time: "10:38",
    proposalType: "event",
    title: "Họp review sprint",
    detail: "Lý do: Trùng lịch",
  },
  {
    id: "h3",
    action: "edited",
    time: "10:41",
    proposalType: "task",
    title: "Viết tài liệu API",
    detail: "Deadline đổi: 10/11",
  },
];
