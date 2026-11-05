import { useState } from "react";
import { FileText, Bot, Clock, Calendar, Loader2, AlertTriangle } from "lucide-react";
import LiveTranscript from "./LiveTranscript";
import ProposalCard from "./ProposalCard";
import ProposalHistory from "./ProposalHistory";
import PersonalCalendar from "./PersonalCalendar";
import AIStatusBar from "./AIStatusBar";
import SyncedTranscript from "../media/SyncedTranscript";
import MediaStatusBar from "../media/MediaStatusBar";
import { proposalsMock, historyMock } from "../../mock/proposalsMock";

const TABS = [
  { id: "transcript", label: "Transcript", icon: FileText },
  { id: "proposals", label: "Proposals", icon: Bot },
  { id: "history", label: "History", icon: Clock },
  { id: "calendar", label: "Lịch", icon: Calendar },
];

const nowLabel = () => new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

/** Thông báo khi media còn đang xử lý / lỗi (chỉ ở mode="media"). */
function ProcessingNotice({ status, progress }) {
  if (status === "failed") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-base-200 p-6 text-center" role="alert">
        <AlertTriangle size={28} className="text-error" aria-hidden />
        <p className="text-sm font-medium">Xử lý thất bại</p>
        <p className="text-xs text-base-content/60">Bấm "Thử lại" ở thanh trạng thái bên dưới.</p>
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-base-200 p-6 text-center">
      <Loader2 size={28} className="text-warning motion-safe:animate-spin" aria-hidden />
      <p className="text-sm font-medium">Kết quả sẽ xuất hiện khi xong</p>
      <progress className="progress progress-warning h-1.5 w-40" value={progress} max={100} aria-label="Tiến trình xử lý" />
      <p className="text-xs text-base-content/60">Bạn vẫn có thể xem/nghe file trong lúc chờ.</p>
    </div>
  );
}

/**
 * AIAssistantPanel — container sidebar: tab switcher + nội dung + AI Status Bar.
 *
 * mode "meeting" (mặc định): transcript realtime, status bar lắng nghe/tạm dừng.
 * mode "media": transcript đồng bộ với trình phát, proposal có "Nghe lại đoạn này",
 *               History bấm để tua, status bar theo tiến trình phân tích.
 *
 * @param {{
 *   mode?: "meeting" | "media",
 *   transcript?: Array, proposals?: Array, history?: Array,
 *   currentTimeMs?: number,
 *   onSeek?: (seconds: number, opts?: { play?: boolean }) => void,
 *   mediaStatus?: string, mediaProgress?: number,
 *   onReanalyze?: () => void, onRetry?: () => void,
 * }} props
 */
export default function AIAssistantPanel({
  mode = "meeting",
  transcript = [],
  proposals: initialProposals = proposalsMock,
  history: initialHistory = historyMock,
  currentTimeMs = 0,
  onSeek,
  mediaStatus = "ready",
  mediaProgress = 0,
  onReanalyze,
  onRetry,
}) {
  const isMedia = mode === "media";
  const [activeTab, setActiveTab] = useState("transcript");
  const [aiStatus, setAiStatus] = useState("listening"); // 'listening'|'processing'|'paused'
  const [proposals, setProposals] = useState(initialProposals);
  const [history, setHistory] = useState(initialHistory);
  const [calendarHighlight, setCalendarHighlight] = useState(null);

  const mediaReady = !isMedia || mediaStatus === "ready";
  const pendingProposals = proposals.filter((p) => p.status === "pending");
  const pendingCount = mediaReady ? pendingProposals.length : 0;

  const addHistory = (entry, proposal) => {
    setHistory((prev) => [
      {
        id: `h${Date.now()}`,
        time: nowLabel(),
        proposalType: proposal.type,
        title: proposal.title,
        sourceMs: proposal.evidenceMs ?? null,
        ...entry,
      },
      ...prev,
    ]);
  };

  // --- Proposal actions ---
  const handleApprove = (proposal) => {
    setProposals((prev) => prev.map((p) => (p.id === proposal.id ? { ...p, status: "approved" } : p)));
    addHistory(
      {
        action: "approved",
        detail: proposal.type === "task" ? `${proposal.assignee ?? ""} · ${proposal.deadline ?? ""}` : `${proposal.dateLabel ?? ""}`,
      },
      proposal
    );
  };

  const handleReject = (proposal) => {
    setProposals((prev) => prev.map((p) => (p.id === proposal.id ? { ...p, status: "rejected" } : p)));
    addHistory({ action: "rejected", detail: "Lý do: Người dùng từ chối" }, proposal);
  };

  const handleEdit = (updatedProposal) => {
    setProposals((prev) => prev.map((p) => (p.id === updatedProposal.id ? { ...updatedProposal, status: "approved" } : p)));
    addHistory(
      { action: "edited", detail: updatedProposal.deadline ? `Deadline đổi: ${updatedProposal.deadline}` : "Đã sửa & duyệt" },
      updatedProposal
    );
  };

  const handleViewCalendar = (proposal) => {
    if (proposal.dateISO) setCalendarHighlight(proposal.dateISO);
    setActiveTab("calendar");
  };

  const handlePlayEvidence = (proposal) => onSeek?.(proposal.evidenceMs / 1000, { play: true });
  const handleSelectSource = (item) => onSeek?.(item.sourceMs / 1000, { play: true });

  const toggleAI = () => {
    setAiStatus((s) => (s === "paused" ? "listening" : "paused"));
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Tab switcher — cố định */}
      <div
        className="flex gap-1 border-b border-base-300 bg-base-100 p-2 shrink-0 overflow-x-auto"
        role="tablist"
        aria-label="Chức năng sidebar"
      >
        {TABS.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              role="tab"
              aria-selected={isActive}
              aria-controls={`tabpanel-${id}`}
              id={`tab-${id}`}
              onClick={() => setActiveTab(id)}
              className={[
                "btn btn-sm rounded-full border-0 flex items-center gap-1 whitespace-nowrap transition-colors duration-150",
                "focus-visible:ring-2 focus-visible:ring-primary-300",
                isActive
                  ? "bg-primary text-primary-content hover:bg-primary-400"
                  : "btn-ghost text-base-content/60 hover:bg-primary-50 hover:text-primary",
              ].join(" ")}
            >
              <Icon size={14} strokeWidth={1.75} aria-hidden />
              <span className="text-xs">{label}</span>
              {id === "proposals" && pendingCount > 0 && (
                <span className="badge badge-error badge-xs ml-0.5">
                  {pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Nội dung tab — cuộn */}
      <div
        className="flex-1 overflow-hidden"
        role="tabpanel"
        id={`tabpanel-${activeTab}`}
        aria-labelledby={`tab-${activeTab}`}
      >
        {activeTab === "transcript" &&
          (!isMedia ? (
            <LiveTranscript />
          ) : mediaReady ? (
            <SyncedTranscript lines={transcript} currentTimeMs={currentTimeMs} onSeek={(s) => onSeek?.(s)} />
          ) : (
            <ProcessingNotice status={mediaStatus} progress={mediaProgress} />
          ))}

        {activeTab === "proposals" &&
          (!mediaReady ? (
            <ProcessingNotice status={mediaStatus} progress={mediaProgress} />
          ) : (
            <div className="h-full overflow-y-auto p-3 bg-base-200">
              {pendingProposals.length === 0 ? (
                <p className="text-center text-sm text-base-content/40 mt-8">
                  Không có đề xuất nào đang chờ xử lý.
                </p>
              ) : (
                pendingProposals.map((p) => (
                  <ProposalCard
                    key={p.id}
                    proposal={p}
                    onApprove={handleApprove}
                    onReject={handleReject}
                    onEdit={handleEdit}
                    onViewCalendar={() => handleViewCalendar(p)}
                    onPlayEvidence={isMedia ? handlePlayEvidence : undefined}
                  />
                ))
              )}
            </div>
          ))}

        {activeTab === "history" && (
          <ProposalHistory history={history} onSelectSource={isMedia ? handleSelectSource : undefined} />
        )}

        {activeTab === "calendar" && (
          <PersonalCalendar
            highlightISO={calendarHighlight}
            onSelectDate={setCalendarHighlight}
          />
        )}
      </div>

      {/* AI Status Bar — cố định đáy */}
      {isMedia ? (
        <MediaStatusBar status={mediaStatus} progress={mediaProgress} onReanalyze={onReanalyze} onRetry={onRetry} />
      ) : (
        <AIStatusBar
          status={aiStatus}
          onToggle={toggleAI}
          onSettings={() => {
            // TODO: mở modal cài đặt AI
          }}
        />
      )}
    </div>
  );
}
