import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { transcriptMock } from "../../mock/transcriptMock";

/**
 * LiveTranscript — tab cuộn hiển thị bản ghi cuộc họp realtime.
 * TODO: nối API thật từ Team 1 ASR
 */
export default function LiveTranscript() {
  const [lines, setLines] = useState(transcriptMock);
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef(null);
  const scrollRef = useRef(null);

  // Auto-scroll xuống khi có dòng mới
  useEffect(() => {
    if (autoScroll && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [lines, autoScroll]);

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    const nearBottom = scrollHeight - scrollTop - clientHeight < 60;
    setAutoScroll(nearBottom);
  };

  const handleClear = () => setLines([]);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-base-300 bg-base-100 shrink-0">
        <span className="text-sm font-semibold text-base-content">📝 Transcript</span>
        <button
          aria-label="Xoá transcript"
          onClick={handleClear}
          className="btn btn-ghost btn-xs btn-circle text-error hover:bg-error/10"
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      {/* Nội dung cuộn */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-3 space-y-3 bg-base-200"
        aria-live="polite"
        aria-label="Bản ghi cuộc họp"
      >
        {lines.length === 0 && (
          <p className="text-center text-sm text-base-content/40 mt-8">
            Chưa có nội dung transcript.
          </p>
        )}

        {lines.map((line) => (
          <TranscriptBubble key={line.id} line={line} />
        ))}

        <div ref={bottomRef} />
      </div>

      {/* Nút về cuối khi user cuộn lên */}
      {!autoScroll && (
        <div className="shrink-0 flex justify-center py-1 bg-base-200 border-t border-base-300">
          <button
            onClick={() => {
              setAutoScroll(true);
              bottomRef.current?.scrollIntoView({ behavior: "smooth" });
            }}
            className="btn btn-xs rounded-full bg-primary text-primary-content border-0 hover:bg-primary-400"
          >
            ↓ Về cuối
          </button>
        </div>
      )}
    </div>
  );
}

/** Một bong bóng transcript */
function TranscriptBubble({ line }) {
  return (
    <div
      className={[
        "rounded-2xl bg-base-100 px-3 py-2 shadow-sm",
        line.is_evidence ? "bg-yellow-50 border-l-2 border-yellow-400" : "",
      ].join(" ")}
    >
      {/* Tên + giờ */}
      <div className="flex items-center gap-2 mb-1">
        <span className="text-xs font-semibold text-base-content">
          {line.speaker}
        </span>
        <span className="text-xs text-base-content/40">· {line.time}</span>
      </div>

      {/* Nội dung */}
      <p
        className={[
          "text-sm text-base-content leading-relaxed",
          !line.is_final ? "opacity-60 italic" : "",
        ].join(" ")}
      >
        {line.text}
        {!line.is_final && (
          <span
            className="ml-0.5 inline-block w-0.5 h-4 bg-base-content/60 animate-pulse align-middle"
            aria-hidden
          />
        )}
      </p>
    </div>
  );
}
