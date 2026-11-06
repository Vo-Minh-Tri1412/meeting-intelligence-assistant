import { useState } from "react";
import {
  Mic, MicOff, Video, VideoOff,
  MonitorUp, Smile, Hand, Languages,
  MoreHorizontal, PhoneOff,
  MessageSquare, Users, Lock, ChevronUp,
} from "lucide-react";

/**
 * CallControlBar — khay điều khiển cuộc gọi kiểu Google Meet.
 * Split-button cho mic/camera, nút tròn, nút kết thúc viên thuốc đỏ.
 *
 * @param {{ onEnd: function }} props
 */
export default function CallControlBar({ onEnd }) {
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);

  return (
    <div className="flex items-center justify-between gap-2 px-2 pb-3 sm:px-4 sm:pb-4">
      {/* Nhóm nút chính — khay bo tròn */}
      <div className="mx-auto flex items-center gap-1.5 rounded-full bg-call-surface px-2 py-2 shadow-lg sm:gap-2 sm:px-3">

        {/* Split-button Mic */}
        <div className="join" aria-label="Điều khiển micro">
          {/* Nửa trái: chọn thiết bị */}
          <button
            aria-label="Chọn thiết bị micro"
            className={[
              "btn join-item h-11 min-h-0 w-7 border-0 px-0 text-white transition-colors duration-150",
              micOn ? "bg-call-control hover:bg-primary-400/40" : "bg-call-mic-off-side",
            ].join(" ")}
          >
            <ChevronUp size={14} aria-hidden />
          </button>
          {/* Nửa phải: bật/tắt mic */}
          <button
            aria-label={micOn ? "Tắt micro" : "Bật micro"}
            onClick={() => setMicOn((v) => !v)}
            className={[
              "btn join-item h-11 min-h-0 w-12 border-0 transition-colors duration-150",
              micOn
                ? "bg-call-control text-white hover:bg-primary-400/40"
                : "bg-call-mic-off text-call-mic-off-fg",
            ].join(" ")}
          >
            {micOn ? <Mic size={20} strokeWidth={1.75} aria-hidden /> : <MicOff size={20} strokeWidth={1.75} aria-hidden />}
          </button>
        </div>

        {/* Split-button Camera */}
        <div className="join" aria-label="Điều khiển camera">
          {/* Nửa trái: chọn thiết bị */}
          <button
            aria-label="Chọn thiết bị camera"
            className={[
              "btn join-item h-11 min-h-0 w-7 border-0 px-0 text-white transition-colors duration-150",
              camOn ? "bg-call-control hover:bg-primary-400/40" : "bg-call-mic-off-side",
            ].join(" ")}
          >
            <ChevronUp size={14} aria-hidden />
          </button>
          {/* Nửa phải: bật/tắt cam */}
          <button
            aria-label={camOn ? "Tắt camera" : "Bật camera"}
            onClick={() => setCamOn((v) => !v)}
            className={[
              "btn join-item h-11 min-h-0 w-12 border-0 transition-colors duration-150",
              camOn
                ? "bg-call-control text-white hover:bg-primary-400/40"
                : "bg-call-mic-off text-call-mic-off-fg",
            ].join(" ")}
          >
            {camOn ? <Video size={20} strokeWidth={1.75} aria-hidden /> : <VideoOff size={20} strokeWidth={1.75} aria-hidden />}
          </button>
        </div>

        <div className="mx-1 hidden h-7 w-px bg-white/10 sm:block" role="separator" />

        {/* Chia sẻ màn hình */}
        <button
          aria-label={sharing ? "Dừng chia sẻ màn hình" : "Chia sẻ màn hình"}
          onClick={() => setSharing((v) => !v)}
          className={[
            "btn btn-circle h-11 w-11 min-h-0 border-0 transition-colors duration-150",
            sharing
              ? "bg-primary text-primary-content"
              : "bg-call-control text-white hover:bg-primary-400/40",
          ].join(" ")}
        >
          <MonitorUp size={20} strokeWidth={1.75} aria-hidden />
        </button>

        {/* Cảm xúc */}
        <button
          aria-label="Gửi cảm xúc"
          className="btn btn-circle hidden h-11 w-11 min-h-0 border-0 bg-call-control text-white hover:bg-primary-400/40 transition-colors duration-150 sm:inline-flex"
        >
          <Smile size={20} strokeWidth={1.75} aria-hidden />
        </button>

        {/* Giơ tay */}
        <button
          aria-label={handRaised ? "Hạ tay" : "Giơ tay"}
          onClick={() => setHandRaised((v) => !v)}
          className={[
            "btn btn-circle h-11 w-11 min-h-0 border-0 transition-colors duration-150",
            handRaised
              ? "bg-primary text-primary-content"
              : "bg-call-control text-white hover:bg-primary-400/40",
          ].join(" ")}
        >
          <Hand size={20} strokeWidth={1.75} aria-hidden />
        </button>

        {/* Dịch */}
        <button
          aria-label="Bật dịch thuật"
          className="btn btn-circle hidden h-11 w-11 min-h-0 border-0 bg-call-control text-white hover:bg-primary-400/40 transition-colors duration-150 sm:inline-flex"
        >
          <Languages size={20} strokeWidth={1.75} aria-hidden />
        </button>

        {/* Thêm */}
        <button
          aria-label="Thêm tuỳ chọn"
          className="btn btn-circle hidden h-11 w-11 min-h-0 border-0 bg-call-control text-white hover:bg-primary-400/40 transition-colors duration-150 sm:inline-flex"
        >
          <MoreHorizontal size={20} strokeWidth={1.75} aria-hidden />
        </button>

        <div className="mx-1 hidden h-7 w-px bg-white/10 sm:block" role="separator" />

        {/* Nút Kết thúc — viên thuốc đỏ */}
        <button
          aria-label="Kết thúc cuộc gọi"
          onClick={onEnd}
          className="btn h-11 w-16 min-h-0 rounded-full border-0 bg-error text-white hover:brightness-110 transition-all duration-150"
        >
          <PhoneOff size={20} strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      {/* Nhóm phụ — góc dưới phải */}
      <div className="hidden gap-1 rounded-full bg-call-surface p-1 md:flex">
        <button
          aria-label="Mở chat"
          className="btn btn-circle h-10 w-10 min-h-0 border-0 bg-transparent text-white hover:bg-call-control transition-colors duration-150"
        >
          <MessageSquare size={18} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          aria-label="Xem người tham gia"
          className="btn btn-circle h-10 w-10 min-h-0 border-0 bg-transparent text-white hover:bg-call-control transition-colors duration-150"
        >
          <Users size={18} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          aria-label="Khoá cuộc họp"
          className="btn btn-circle h-10 w-10 min-h-0 border-0 bg-transparent text-white hover:bg-call-control transition-colors duration-150"
        >
          <Lock size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}
