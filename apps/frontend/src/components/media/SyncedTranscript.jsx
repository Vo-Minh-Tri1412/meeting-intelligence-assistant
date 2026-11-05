import { useMemo, useState } from "react";
import { ArrowDownToLine } from "lucide-react";
import SearchBar from "../common/SearchBar";
import { useTranscriptSync } from "../../hooks/useTranscriptSync";
import { formatClock, matchesQuery } from "../../lib/format";

/**
 * SyncedTranscript — tab Transcript ở trang phát (AI Panel mode="media").
 * - Dòng đang phát được tô nổi và tự cuộn vào giữa.
 * - Người dùng tự cuộn → dừng tự cuộn, hiện nút "Về chỗ đang phát".
 * - Bấm một dòng → tua tới start_ms của dòng đó.
 *
 * @param {{ lines: Array, currentTimeMs: number, onSeek: (seconds: number) => void }} props
 */
export default function SyncedTranscript({ lines, currentTimeMs, onSeek }) {
  const [query, setQuery] = useState("");
  const { containerRef, registerLine, activeId, following, pauseFollowing, resumeFollowing } = useTranscriptSync(
    lines,
    currentTimeMs
  );

  const visibleLines = useMemo(
    () => (query.trim() ? lines.filter((l) => matchesQuery(`${l.speaker} ${l.text}`, query)) : lines),
    [lines, query]
  );

  const handleQuery = (value) => {
    setQuery(value);
    if (value.trim()) pauseFollowing();
  };

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-base-300 bg-base-100 px-3 py-2">
        <SearchBar value={query} onChange={handleQuery} placeholder="Tìm trong transcript…" label="Tìm trong transcript" className="h-9" />
        {query.trim() && (
          <p className="mt-1 px-1 text-xs text-base-content/60" aria-live="polite">
            {visibleLines.length} dòng khớp
          </p>
        )}
      </div>

      <div
        ref={containerRef}
        onWheel={pauseFollowing}
        onTouchMove={pauseFollowing}
        className="relative flex-1 space-y-2 overflow-y-auto bg-base-200 p-3"
        aria-label="Transcript đồng bộ với trình phát"
      >
        {visibleLines.length === 0 && (
          <p className="mt-8 text-center text-sm text-base-content/50">
            {lines.length === 0 ? "Chưa có nội dung transcript." : "Không có dòng nào khớp."}
          </p>
        )}

        {visibleLines.map((line) => {
          const isActive = line.id === activeId;
          return (
            <button
              key={line.id}
              ref={registerLine(line.id)}
              type="button"
              onClick={() => onSeek(line.start_ms / 1000)}
              aria-current={isActive ? "true" : undefined}
              aria-label={`${formatClock(line.start_ms / 1000)}, ${line.speaker}: ${line.text}. Bấm để tua tới đây`}
              className={[
                "block w-full rounded-2xl px-3 py-2 text-left shadow-sm outline-none transition-colors duration-150",
                "focus-visible:ring-2 focus-visible:ring-primary-300",
                isActive
                  ? "border-l-2 border-primary bg-primary-50"
                  : line.is_evidence
                  ? "border-l-2 border-yellow-400 bg-yellow-50 hover:bg-yellow-100"
                  : "bg-base-100 hover:bg-primary-50",
              ].join(" ")}
            >
              <span className="mb-0.5 flex items-center gap-2 text-xs">
                <span className={`tabular-nums ${isActive ? "font-semibold text-primary" : "text-base-content/50"}`}>
                  {isActive ? "▶ " : ""}
                  {formatClock(line.start_ms / 1000)}
                </span>
                <span className="font-semibold text-base-content">{line.speaker}</span>
              </span>
              <span className="block text-sm leading-relaxed text-base-content">{line.text}</span>
            </button>
          );
        })}
      </div>

      {!following && activeId && !query.trim() && (
        <div className="flex shrink-0 justify-center border-t border-base-300 bg-base-200 py-1">
          <button
            type="button"
            onClick={resumeFollowing}
            className="btn btn-xs rounded-full border-0 bg-primary text-primary-content hover:bg-primary-400"
          >
            <ArrowDownToLine size={12} aria-hidden /> Về chỗ đang phát
          </button>
        </div>
      )}
    </div>
  );
}
