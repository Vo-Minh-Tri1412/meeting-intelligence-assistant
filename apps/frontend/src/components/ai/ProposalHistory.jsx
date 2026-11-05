import { historyMock } from "../../mock/proposalsMock";

/**
 * ProposalHistory — tab lịch sử Duyệt / Từ chối / Sửa trong phiên.
 *
 * @param {{ history?: Array }} props
 */
export default function ProposalHistory({ history = historyMock }) {
  const actionConfig = {
    approved: {
      label: "✅ Đã duyệt",
      borderClass: "border-l-4 border-success",
      textClass: "text-success",
    },
    rejected: {
      label: "✗ Từ chối",
      borderClass: "border-l-4 border-error",
      textClass: "text-error",
    },
    edited: {
      label: "✎ Sửa & duyệt",
      borderClass: "border-l-4 border-primary",
      textClass: "text-primary",
    },
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-3 py-2 border-b border-base-300 bg-base-100 shrink-0">
        <span className="text-sm font-semibold text-base-content">🕐 Lịch sử phiên họp này</span>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-base-200">
        {history.length === 0 && (
          <p className="text-center text-sm text-base-content/40 mt-8">
            Chưa có quyết định nào trong phiên này.
          </p>
        )}

        {history.map((item) => {
          const cfg = actionConfig[item.action] ?? actionConfig.approved;
          return (
            <div
              key={item.id}
              className={`${cfg.borderClass} bg-base-100 rounded-r-xl px-3 py-2 shadow-sm`}
            >
              <div className="flex items-center justify-between mb-0.5">
                <span className={`text-xs font-semibold ${cfg.textClass}`}>
                  {cfg.label}
                </span>
                <span className="text-xs text-base-content/40">{item.time}</span>
              </div>
              <p className="text-sm font-medium text-base-content">
                {item.proposalType === "task" ? "📋" : "📅"} {item.title}
              </p>
              {item.detail && (
                <p className="text-xs text-base-content/60 mt-0.5">→ {item.detail}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
