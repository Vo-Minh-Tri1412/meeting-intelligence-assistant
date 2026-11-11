// Vietnamese, user-facing text for live ASR errors. The raw message stays available as a tooltip.
const RULES = [
  [/Microphone|track ended/i, "Không truy cập được micro. Hãy bật micro rồi thử lại."],
  [/16000|16 ?kHz/i, "Trình duyệt không hỗ trợ thu âm 16 kHz. Hãy dùng Chrome hoặc Edge bản mới."],
  [/already has an ASR producer/i, "Đã có người khác đang bật ASR trong cuộc họp này."],
  [/disabled/i, "ASR trực tiếp đang tắt trên máy chủ."],
  [/capacity occupied/i, "Máy chủ ASR đang bận với phiên khác."],
  [/overflow|overrun|no PCM credit/i, "Máy chủ ASR xử lý không kịp, âm thanh bị dồn quá nhiều."],
  [/timeout/i, "Máy chủ ASR phản hồi quá chậm."],
  [/disconnect|connection failed|left/i, "Mất kết nối tới máy chủ ASR."],
  [/suspended|clock/i, "Trình duyệt tạm dừng thu âm (tab bị ẩn hoặc thiết bị thay đổi)."],
  [/Unauthorized|membership/i, "Bạn chưa ở trong phòng họp hoặc phiên đăng nhập đã hết hạn."],
];

export function friendlyAudioError(message) {
  if (!message) return "";
  for (const [pattern, text] of RULES) if (pattern.test(message)) return text;
  return "Chép lời trực tiếp gặp lỗi.";
}
