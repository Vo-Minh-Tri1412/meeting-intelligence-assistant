import { historyMock } from "../../mock/proposalsMock";
import { formatClock } from "../../lib/format";

/**
 * ProposalHistory — tab lịch sử Duyệt / Từ chối / Sửa trong phiên.
 *
 * @param {{ history?: Array, onSelectSource?: (item) => void }} props
 *   onSelectSource — trang phát: bấm mục có `sourceMs` để tua tới đoạn nguồn
 */
export default function ProposalHistory({ history = historyMock, onSelectSource }) {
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
          const seekable = Boolean(onSelectSource) && item.sourceMs != null;
          const Wrapper = seekable ? "button" : "div";
          return (
            <Wrapper
              key={item.id}
              {...(seekable
                ? {
                    type: "button",
                    onClick: () => onSelectSource(item),
                    "aria-label": `${cfg.label}: ${item.title}. Bấm để tua tới đoạn nguồn lúc ${formatClock(item.sourceMs / 1000)}`,
                  }
                : {})}
              className={[
                `${cfg.borderClass} block w-full text-left bg-base-100 rounded-r-xl px-3 py-2 shadow-sm`,
                seekable ? "hover:bg-primary-50 focus-visible:ring-2 focus-visible:ring-primary-300 outline-none" : "",
              ].join(" ")}
            >
              <span className="flex items-center justify-between mb-0.5">
                <span className={`text-xs font-semibold ${cfg.textClass}`}>
                  {cfg.label}
                </span>
                <span className="text-xs text-base-content/40">{item.time}</span>
              </span>
              <span className="block text-sm font-medium text-base-content">
                {item.proposalType === "task" ? "📋" : "📅"} {item.title}
              </span>
              {item.detail && (
                <span className="block text-xs text-base-content/60 mt-0.5">→ {item.detail}</span>
              )}
              {seekable && (
                <span className="block text-xs text-primary mt-0.5 tabular-nums">
                  ▶ Nghe đoạn nguồn · {formatClock(item.sourceMs / 1000)}
                </span>
              )}
            </Wrapper>
          );
        })}
      </div>
    </div>
  );
}
