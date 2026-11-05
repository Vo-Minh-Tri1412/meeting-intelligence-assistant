import { useState } from "react";
import { FileText, Bot, Clock, Calendar } from "lucide-react";
import LiveTranscript from "./LiveTranscript";
import ProposalCard from "./ProposalCard";
import ProposalHistory from "./ProposalHistory";
import PersonalCalendar from "./PersonalCalendar";
import AIStatusBar from "./AIStatusBar";
import { proposalsMock, historyMock } from "../../mock/proposalsMock";

const TABS = [
  { id: "transcript", label: "Transcript", icon: FileText },
  { id: "proposals", label: "Proposals", icon: Bot },
  { id: "history", label: "History", icon: Clock },
  { id: "calendar", label: "Lịch", icon: Calendar },
];

/**
 * AIAssistantPanel — container sidebar: tab switcher + nội dung + AI Status Bar.
 */
export default function AIAssistantPanel() {
  const [activeTab, setActiveTab] = useState("transcript");
  const [aiStatus, setAiStatus] = useState("listening"); // 'listening'|'processing'|'paused'
  const [proposals, setProposals] = useState(proposalsMock);
  const [history, setHistory] = useState(historyMock);
  const [calendarHighlight, setCalendarHighlight] = useState(null);

  const pendingCount = proposals.filter((p) => p.status === "pending").length;

  // --- Proposal actions ---
  const handleApprove = (proposal) => {
    setProposals((prev) =>
      prev.map((p) => p.id === proposal.id ? { ...p, status: "approved" } : p)
    );
    setHistory((prev) => [
      {
        id: `h${Date.now()}`,
        action: "approved",
        time: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }),
        proposalType: proposal.type,
        title: proposal.title,
        detail: proposal.type === "task"
          ? `${proposal.assignee ?? ""} · ${proposal.deadline ?? ""}`
          : `${proposal.dateLabel ?? ""}`,
      },
      ...prev,
    ]);
  };

  const handleReject = (proposal) => {
    setProposals((prev) =>
      prev.map((p) => p.id === proposal.id ? { ...p, status: "rejected" } : p)
    );
    setHistory((prev) => [
      {
        id: `h${Date.now()}`,
        action: "rejected",
        time: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }),
        proposalType: proposal.type,
        title: proposal.title,
        detail: "Lý do: Người dùng từ chối",
      },
      ...prev,
    ]);
  };

  const handleEdit = (updatedProposal) => {
    setProposals((prev) =>
      prev.map((p) => p.id === updatedProposal.id ? { ...updatedProposal, status: "approved" } : p)
    );
    setHistory((prev) => [
      {
        id: `h${Date.now()}`,
        action: "edited",
        time: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }),
        proposalType: updatedProposal.type,
        title: updatedProposal.title,
        detail: updatedProposal.deadline ? `Deadline đổi: ${updatedProposal.deadline}` : "Đã sửa & duyệt",
      },
      ...prev,
    ]);
  };

  const handleViewCalendar = (proposal) => {
    // Lấy ngày từ proposal.dateISO
    if (proposal.dateISO) {
      const day = new Date(proposal.dateISO).getDate();
      setCalendarHighlight(day);
    }
    setActiveTab("calendar");
  };

  const toggleAI = () => {
    setAiStatus((s) => s === "paused" ? "listening" : "paused");
  };

  const pendingProposals = proposals.filter((p) => p.status === "pending");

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
        {activeTab === "transcript" && <LiveTranscript />}

        {activeTab === "proposals" && (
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
                />
              ))
            )}
          </div>
        )}

        {activeTab === "history" && <ProposalHistory history={history} />}

        {activeTab === "calendar" && (
          <PersonalCalendar
            highlightDay={calendarHighlight}
            onSelectDay={setCalendarHighlight}
          />
        )}
      </div>

      {/* AI Status Bar — cố định đáy */}
      <AIStatusBar
        status={aiStatus}
        onToggle={toggleAI}
        onSettings={() => {
          // TODO: mở modal cài đặt AI
        }}
      />
    </div>
  );
}
