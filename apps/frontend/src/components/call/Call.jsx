import { useState, useCallback } from "react";
import { MicOff } from "lucide-react";
import SplitLayout from "../../layouts/SplitLayout";
import CallControlBar from "./CallControlBar";
import AIAssistantPanel from "../ai/AIAssistantPanel";

// Dữ liệu mock thành viên cuộc họp
// TODO: nối API thật
const MOCK_MEMBERS = [
  { id: 1, initials: "VA", name: "Văn A", micOn: true, isSpeaking: true },
  { id: 2, initials: "TB", name: "Thị B", micOn: false, isSpeaking: false },
  { id: 3, initials: "LG", name: "Long", micOn: true, isSpeaking: false },
];

/**
 * Call — màn hình cuộc gọi chính.
 * Hai cột: khu vực cuộc gọi (trái) + AIAssistantPanel (phải), qua SplitLayout
 * (thanh kéo ở ≥1024px, drawer ở màn hình nhỏ).
 *
 * @param {{ onEnd?: () => void, panelOpen?: boolean, onPanelOpenChange?: (open: boolean) => void }} props
 */
export default function Call({ onEnd, panelOpen = false, onPanelOpenChange = () => {} }) {
  const handleEnd = useCallback(() => {
    // TODO: kết thúc cuộc gọi WebRTC thật
    onEnd?.();
  }, [onEnd]);

  return (
    <div className="flex h-full flex-col bg-base-200 text-base-content overflow-hidden">
      <SplitLayout
        left={<CallColumn onEnd={handleEnd} />}
        right={<AIAssistantPanel />}
        drawerOpen={panelOpen}
        onDrawerOpenChange={onPanelOpenChange}
      />
    </div>
  );
}

/** Khu vực video cuộc gọi + thanh điều khiển */
function CallColumn({ onEnd }) {
  const [activeMemberId, setActiveMemberId] = useState(1);

  const activeMember = MOCK_MEMBERS.find((m) => m.id === activeMemberId) ?? MOCK_MEMBERS[0];

  return (
    <div className="flex flex-col h-full bg-call-bg">
      {/* Vùng video chính */}
      <div className="flex flex-1 overflow-hidden gap-2 p-3">
        {/* Màn hình chính (người đang nói / chia sẻ màn hình) */}
        <div className="relative flex-1 rounded-2xl bg-call-surface overflow-hidden">
          {/* Avatar / video */}
          <div className="flex h-full items-center justify-center">
            <div className="avatar placeholder">
              <div className="w-24 rounded-full bg-primary-50 text-primary text-3xl font-bold">
                <span>{activeMember.initials}</span>
              </div>
            </div>
          </div>

          {/* Nhãn tên người nói */}
          <div className="absolute bottom-2 left-2 rounded-md bg-black/50 px-2 py-0.5 text-sm text-white backdrop-blur">
            {activeMember.name}
            {activeMember.isSpeaking && (
              <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-success animate-pulse" aria-hidden />
            )}
          </div>

          {/* Icon mic tắt */}
          {!activeMember.micOn && (
            <div className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-call-mic-off-side text-white">
              <MicOff size={12} aria-label="Micro đang tắt" />
            </div>
          )}
        </div>

        {/* Danh sách thành viên — cột dọc bên phải vùng chính */}
        <div className="flex flex-col gap-2 w-24 shrink-0 overflow-y-auto">
          {MOCK_MEMBERS.map((member) => (
            <MemberTile
              key={member.id}
              member={member}
              isActive={member.id === activeMemberId}
              onClick={() => setActiveMemberId(member.id)}
            />
          ))}
        </div>
      </div>

      {/* Thanh điều khiển */}
      <CallControlBar onEnd={onEnd} />
    </div>
  );
}

/** Ô thành viên nhỏ */
function MemberTile({ member, isActive, onClick }) {
  return (
    <button
      onClick={onClick}
      aria-label={`Xem video của ${member.name}`}
      aria-pressed={isActive}
      className={[
        "relative rounded-2xl bg-call-surface aspect-square flex items-center justify-center overflow-hidden",
        "transition-all duration-150 outline-none",
        isActive ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100",
        "focus-visible:ring-2 focus-visible:ring-primary-300",
      ].join(" ")}
    >
      {/* Avatar */}
      <div className="avatar placeholder">
        <div className="w-12 rounded-full bg-primary-50 text-primary text-sm font-bold">
          <span>{member.initials}</span>
        </div>
      </div>

      {/* Tên nhỏ */}
      <div className="absolute bottom-0 inset-x-0 text-center text-white text-xs bg-black/40 py-0.5 truncate px-1">
        {member.name}
      </div>

      {/* Icon mic tắt */}
      {!member.micOn && (
        <div className="absolute right-1 top-1 grid h-4 w-4 place-items-center rounded-full bg-call-mic-off-side text-white">
          <MicOff size={8} aria-label="Micro đang tắt" />
        </div>
      )}
    </button>
  );
}
