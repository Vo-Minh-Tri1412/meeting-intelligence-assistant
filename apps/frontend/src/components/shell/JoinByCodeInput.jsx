import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Keyboard } from "lucide-react";

/** Lấy mã cuộc họp từ mã thuần hoặc đường liên kết (…/meeting/abc-123). */
function extractMeetingCode(input) {
  const value = input.trim();
  if (!value) return "";
  const match = value.match(/meeting\/([^/?#]+)/);
  if (match) return match[1];
  return value.replace(/\s+/g, "-");
}

/**
 * JoinByCodeInput — ô "Nhập mã hoặc đường liên kết" + nút "Tham gia" (kiểu Google Meet).
 * TODO: nối API thật — kiểm tra mã cuộc họp tồn tại trước khi vào
 */
export default function JoinByCodeInput({ className = "" }) {
  const [value, setValue] = useState("");
  const navigate = useNavigate();
  const code = extractMeetingCode(value);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!code) return;
    navigate(`/meeting/${encodeURIComponent(code)}`);
    setValue("");
  };

  return (
    <form onSubmit={handleSubmit} className={`flex items-center gap-1 ${className}`} role="search">
      <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full bg-white/10 px-4 focus-within:ring-2 focus-within:ring-primary-300">
        <Keyboard size={18} strokeWidth={1.75} className="shrink-0 text-neutral-content/60" aria-hidden />
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Nhập mã hoặc đường liên kết"
          aria-label="Mã hoặc đường liên kết cuộc họp"
          className="w-full min-w-0 bg-transparent text-sm text-neutral-content outline-none placeholder:text-neutral-content/50"
        />
      </label>
      <button
        type="submit"
        disabled={!code}
        className="btn btn-ghost btn-sm rounded-full text-primary-300 hover:bg-white/10 disabled:bg-transparent disabled:text-neutral-content/30"
      >
        Tham gia
      </button>
    </form>
  );
}
