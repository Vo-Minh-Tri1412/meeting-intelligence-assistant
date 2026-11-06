// Mock transcript data — 8 dòng mẫu
// TODO: nối API thật từ Team 1 ASR

/** @type {Array<{id: string, speaker: string, time: string, text: string, is_final: boolean, is_evidence?: boolean}>} */
export const transcriptMock = [
  {
    id: "t1",
    speaker: "Nguyễn Văn A",
    time: "10:30:05",
    text: "Chào mọi người, hôm nay chúng ta họp để chốt plan cho sprint này.",
    is_final: true,
    is_evidence: false,
  },
  {
    id: "t2",
    speaker: "Trần Thị B",
    time: "10:30:22",
    text: "Ok, em đã chuẩn bị slide rồi. Bắt đầu từ phần backend nhé?",
    is_final: true,
    is_evidence: false,
  },
  {
    id: "t3",
    speaker: "Lê Văn Long",
    time: "10:31:00",
    text: "Anh Long sẽ làm backend, xong trước thứ 6.",
    is_final: true,
    is_evidence: true,
  },
  {
    id: "t4",
    speaker: "Nguyễn Văn A",
    time: "10:31:40",
    text: "Tốt. Chúng ta chốt deadline vào thứ 6 tuần sau nhé.",
    is_final: true,
    is_evidence: true,
  },
  {
    id: "t5",
    speaker: "Trần Thị B",
    time: "10:32:28",
    text: "Ok, ai phụ trách backend?",
    is_final: true,
    is_evidence: false,
  },
  {
    id: "t6",
    speaker: "Nguyễn Văn A",
    time: "10:32:41",
    text: "Viết tài liệu API cũng cần hoàn thành trước ngày 10.",
    is_final: true,
    is_evidence: true,
  },
  {
    id: "t7",
    speaker: "Trần Thị B",
    time: "10:33:15",
    text: "Chiều thứ 4 họp lại nhé, từ 2 đến 3 giờ.",
    is_final: true,
    is_evidence: true,
  },
  {
    id: "t8",
    speaker: "Lê Văn Long",
    time: "10:33:30",
    text: "Được, mình sẽ chuẩn bị...",
    is_final: false,
    is_evidence: false,
  },
];
