// Mock nội dung đã xử lý của video/audio: transcript có mốc thời gian, sóng âm,
// proposal kèm thời điểm bằng chứng và lịch sử quyết định.
// TODO: nối API thật (Team 1 ASR + Team 2 Intelligence)

/** Sóng âm giả: mảng biên độ 0..1, ổn định theo seed. */
function makeWaveform(seed, count = 160) {
  return Array.from({ length: count }, (_, i) => {
    const v =
      Math.sin(i * 0.37 + seed) * 0.6 +
      Math.sin(i * 1.13 + seed * 2) * 0.3 +
      Math.sin(i * 0.07) * 0.25;
    return Math.min(1, 0.15 + Math.abs(v) * 0.85);
  });
}

/** Gắn end_ms = start_ms của dòng kế tiếp (hoặc +8s cho dòng cuối). */
function withEnd(lines) {
  return lines.map((line, i) => ({
    is_final: true,
    is_evidence: false,
    ...line,
    end_ms: lines[i + 1]?.start_ms ?? line.start_ms + 8000,
  }));
}

const sec = (m, s) => (m * 60 + s) * 1000;

const reviewSprintDetail = {
  transcript: withEnd([
    { id: "m3-01", speaker: "Nguyễn Văn A", start_ms: sec(0, 12), text: "Chào mọi người, mình bắt đầu review sprint 3 nhé." },
    { id: "m3-02", speaker: "Trần Thị B", start_ms: sec(0, 28), text: "Ai trình bày phần backend trước?" },
    { id: "m3-03", speaker: "Nguyễn Văn A", start_ms: sec(0, 41), text: "Long trình bày trước, sau đó tới phần giao diện." },
    { id: "m3-04", speaker: "Long", start_ms: sec(1, 30), text: "Bên backend đã xong API đăng nhập và lưu transcript." },
    { id: "m3-05", speaker: "Long", start_ms: sec(2, 55), text: "Phần kiểm tra xung đột lịch thì chưa viết test." },
    { id: "m3-06", speaker: "Trần Thị B", start_ms: sec(4, 12), text: "Vậy báo cáo backend anh Long hoàn thiện trước thứ Sáu được không?" },
    { id: "m3-07", speaker: "Long", start_ms: sec(4, 30), text: "Được, anh làm xong báo cáo backend trước thứ Sáu.", is_evidence: true },
    { id: "m3-08", speaker: "Nguyễn Văn A", start_ms: sec(6, 5), text: "Phần giao diện thì Thành đã làm xong AI Panel." },
    { id: "m3-09", speaker: "Thành", start_ms: sec(7, 40), text: "Em đang làm tiếp trang lịch sử và trang phát video." },
    { id: "m3-10", speaker: "Trần Thị B", start_ms: sec(9, 18), text: "Trang phát có đồng bộ transcript luôn không?" },
    { id: "m3-11", speaker: "Thành", start_ms: sec(9, 31), text: "Có, bấm vào dòng nào thì video tua tới đó." },
    { id: "m3-12", speaker: "Nguyễn Văn A", start_ms: sec(12, 2), text: "Tài liệu API cũng cần có trước ngày 10." },
    { id: "m3-13", speaker: "Trần Thị B", start_ms: sec(12, 20), text: "Để em viết tài liệu API, hạn ngày 10 nhé.", is_evidence: true },
    { id: "m3-14", speaker: "Long", start_ms: sec(15, 45), text: "Team 2 hỏi lại format proposal, mình gửi contract v0.1." },
    { id: "m3-15", speaker: "Nguyễn Văn A", start_ms: sec(18, 10), text: "Mình nên họp review lại vào chiều thứ Tư tuần sau." },
    { id: "m3-16", speaker: "Trần Thị B", start_ms: sec(18, 26), text: "Chiều thứ Tư họp lại nhé, từ 2 đến 3 giờ.", is_evidence: true },
    { id: "m3-17", speaker: "Long", start_ms: sec(18, 40), text: "Chiều thứ Tư mình có sinh hoạt lớp, nhưng chắc kịp." },
    { id: "m3-18", speaker: "Thành", start_ms: sec(22, 15), text: "Em sẽ gửi bản demo giao diện lên nhóm tối nay.", is_evidence: true },
    { id: "m3-19", speaker: "Nguyễn Văn A", start_ms: sec(26, 50), text: "Còn vấn đề gì nữa không mọi người?" },
    { id: "m3-20", speaker: "Trần Thị B", start_ms: sec(27, 5), text: "Không, em hết rồi." },
    { id: "m3-21", speaker: "Nguyễn Văn A", start_ms: sec(31, 58), text: "Vậy kết thúc buổi review ở đây. Cảm ơn mọi người." },
  ]),
  proposals: [
    {
      id: "pm3-1",
      type: "task",
      status: "pending",
      title: "Hoàn thiện báo cáo BE",
      assignee: "Long",
      deadline: "T6, 06/11",
      evidence: "Được, anh làm xong báo cáo backend trước thứ Sáu.",
      evidenceMs: sec(4, 30),
      conflict: null,
    },
    {
      id: "pm3-2",
      type: "event",
      status: "pending",
      title: "Họp review sprint",
      timeRange: "14:00–15:00",
      dateLabel: "T4, 11/11",
      dateISO: "2026-11-11",
      attendees: ["Văn A", "Thị B", "Long", "Thành"],
      evidence: "Chiều thứ Tư họp lại nhé, từ 2 đến 3 giờ.",
      evidenceMs: sec(18, 26),
      conflict: { title: "Sinh hoạt lớp", time: "13:00–15:00" },
    },
    {
      id: "pm3-3",
      type: "task",
      status: "pending",
      title: "Viết tài liệu API",
      assignee: "Thị B",
      deadline: "10/11",
      evidence: "Để em viết tài liệu API, hạn ngày 10 nhé.",
      evidenceMs: sec(12, 20),
      conflict: null,
    },
  ],
  history: [
    {
      id: "hm3-1",
      action: "approved",
      time: "10:20",
      proposalType: "task",
      title: "Gửi bản demo giao diện",
      detail: "Thành · tối 04/11",
      sourceMs: sec(22, 15),
    },
  ],
  waveform: makeWaveform(3),
};

const weeklyMeetingDetail = {
  transcript: withEnd([
    { id: "m2-01", speaker: "Nguyễn Văn A", start_ms: sec(0, 8), text: "Hôm nay mình rà lại tiến độ tuần 8." },
    { id: "m2-02", speaker: "Quân", start_ms: sec(1, 40), text: "Team 1 đã thử Faster-Whisper với file ghi âm mẫu." },
    { id: "m2-03", speaker: "Trí", start_ms: sec(5, 12), text: "Team 2 đang gán nhãn dữ liệu cho router." },
    { id: "m2-04", speaker: "Thành", start_ms: sec(9, 30), text: "Giao diện AI Panel gần xong, cần slide để demo." },
    { id: "m2-05", speaker: "Nguyễn Văn A", start_ms: sec(10, 2), text: "Thành chuẩn bị slide demo trước thứ Hai nhé.", is_evidence: true },
    { id: "m2-06", speaker: "Thành", start_ms: sec(10, 15), text: "Dạ, em làm xong trước thứ Hai." },
    { id: "m2-07", speaker: "Long", start_ms: sec(21, 44), text: "Mình cần thống nhất contract proposal với Team 2." },
    { id: "m2-08", speaker: "Thiên", start_ms: sec(25, 3), text: "Tối thứ Bảy họp riêng phần contract được không?" },
    { id: "m2-09", speaker: "Nguyễn Văn A", start_ms: sec(39, 20), text: "Ok, vậy hết buổi họp. Cảm ơn cả nhóm." },
  ]),
  proposals: [
    {
      id: "pm2-1",
      type: "task",
      status: "pending",
      title: "Chuẩn bị slide demo",
      assignee: "Thành",
      deadline: "T2, 02/11",
      evidence: "Thành chuẩn bị slide demo trước thứ Hai nhé.",
      evidenceMs: sec(10, 2),
      conflict: null,
    },
  ],
  history: [],
  waveform: makeWaveform(8),
};

const detailsById = {
  "med-003": reviewSprintDetail,
  "med-002": weeklyMeetingDetail,
};

/** Nội dung đã xử lý của một media; media chưa có dữ liệu riêng dùng bản mẫu chung. */
export function getMediaDetail(id) {
  return detailsById[id] ?? weeklyMeetingDetail;
}
