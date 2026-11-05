/**
 * HistoryTabs — 2 tab dạng pill: Cuộc họp online / Video-Audio đã tải lên.
 *
 * @param {{ tabs: Array<{ id: string, label: string, count?: number }>, activeTab: string, onChange: (id: string) => void }} props
 */
export default function HistoryTabs({ tabs, activeTab, onChange }) {
  const handleKeyDown = (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const index = tabs.findIndex((t) => t.id === activeTab);
    const next = tabs[(index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    onChange(next.id);
    document.getElementById(`history-tab-${next.id}`)?.focus();
  };

  return (
    <div role="tablist" aria-label="Loại lịch sử" className="flex flex-wrap gap-2" onKeyDown={handleKeyDown}>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            id={`history-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-controls="history-panel"
            tabIndex={isActive ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={[
              "btn btn-sm rounded-full transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary-300",
              isActive
                ? "border-0 bg-primary text-primary-content hover:bg-primary-400"
                : "btn-ghost text-base-content/70 hover:bg-primary-50 hover:text-primary",
            ].join(" ")}
          >
            {tab.label}
            {tab.count != null && (
              <span className={`tabular-nums ${isActive ? "text-primary-content/80" : "text-base-content/50"}`}>· {tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
