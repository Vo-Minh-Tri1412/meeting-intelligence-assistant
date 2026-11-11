import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Bell, BellOff, Loader2, Pause, Play, Sparkles, X, Zap,
} from "lucide-react";
import LiveProposalCard from "./LiveProposalCard.jsx";
import { secondsUntil, sortedCards } from "./liveState.js";

const INTERVALS = [
  { ms: 30000, label: "30 giây" },
  { ms: 60000, label: "1 phút" },
  { ms: 120000, label: "2 phút" },
];

const NEW_WINDOW_MS = 2 * 60 * 1000;
const TRIGGER_LABEL = { auto: "Tự động", manual: "Thủ công" };

function clock(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
}

function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function StatusBar({ status, isHost, actions, asrRunning }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const now = useNow(Boolean(status?.nextRunAt));
  if (!status) return <div className="live-status">Đang kết nối tới trợ lý LLM…</div>;

  const wait = secondsUntil(status.nextRunAt, now);
  const stateText = {
    analyzing: <><Loader2 size={13} className="live-spin" /> Đang phân tích…</>,
    idle: <><Sparkles size={13} /> Đang theo dõi</>,
    paused: <><Pause size={13} /> Đã tạm dừng</>,
    error: <><AlertCircle size={13} /> Lỗi lượt gần nhất</>,
  }[status.state];

  const act = async (fn) => {
    setBusy(true);
    setMessage("");
    const res = await fn();
    setBusy(false);
    if (!res?.ok) setMessage(res?.message || "Không thực hiện được.");
  };

  return (
    <div className="live-status">
      <div className={`live-state live-state--${status.state}`} role="status">{stateText}</div>
      <div className="live-status-meta">
        <span>Lần cuối: {clock(status.lastRunAt)}</span>
        {wait !== null && status.state !== "analyzing" && <span>Lượt tới: ~{wait}s</span>}
        {status.pendingSegments > 0 && <span>{status.pendingSegments} câu mới chờ phân tích</span>}
      </div>
      {status.state === "error" && status.lastError && <p className="live-error">{status.lastError}</p>}
      {!asrRunning && status.segmentCount === 0 && (
        <p className="live-note">Bật “Start ASR” để có transcript cho LLM phân tích.</p>
      )}
      {isHost && (
        <div className="live-controls">
          <button type="button" className="live-btn" disabled={busy}
            onClick={() => act(() => actions.setAuto(!status.auto))}
            title={status.auto ? "Tạm dừng phân tích tự động" : "Bật phân tích tự động"}>
            {status.auto ? <Pause size={13} /> : <Play size={13} />} {status.auto ? "Tạm dừng" : "Tự động"}
          </button>
          <select value={status.intervalMs} disabled={busy} aria-label="Chu kỳ phân tích"
            onChange={(e) => act(() => actions.setIntervalMs(Number(e.target.value)))}>
            {INTERVALS.map((i) => <option key={i.ms} value={i.ms}>Mỗi {i.label}</option>)}
          </select>
          <button type="button" className="live-btn live-btn--primary"
            disabled={busy || status.state === "analyzing"} onClick={() => act(actions.analyzeNow)}>
            <Zap size={13} /> Phân tích ngay
          </button>
        </div>
      )}
      {message && <p className="live-error" role="alert">{message}</p>}
    </div>
  );
}

function RunTimeline({ runs }) {
  if (!runs.length) return <p className="live-empty">Chưa có lượt phân tích nào.</p>;
  return (
    <ol className="live-timeline">
      {runs.map((run) => (
        <li key={run.id} className={`live-run live-run--${run.status}`}>
          <div className="live-run-head">
            <strong>{clock(run.startedAt)}</strong>
            <span>{TRIGGER_LABEL[run.trigger] || run.trigger}</span>
            <span>{run.segmentCount} câu</span>
          </div>
          {run.status === "failed" ? (
            <p className="live-error">{run.error}</p>
          ) : (
            <>
              <p className="live-run-counts">
                {run.newIds?.length || 0} đề xuất mới · {run.updatedIds?.length || 0} cập nhật
              </p>
              {run.summary && <p className="live-run-summary">{run.summary}</p>}
              {run.questions?.length > 0 && (
                <ul className="live-run-questions">{run.questions.map((q) => <li key={q}>{q}</li>)}</ul>
              )}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

export default function LivePanel({
  live, meetingId, onClose, onSeekSegment, focusCardId, soundOn, onToggleSound, asrRunning,
}) {
  const { state } = live;
  const [tab, setTab] = useState("proposals");
  const cards = useMemo(() => sortedCards(state), [state]);
  const pendingCount = cards.filter((c) => c.status === "pending").length;

  useEffect(() => {
    if (!focusCardId) return;
    setTab("proposals");
    const timer = window.setTimeout(() => {
      document.querySelector(`.live-panel [data-card-id="${CSS.escape(focusCardId)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusCardId]);

  return (
    <aside className="live-panel" aria-label="Đề xuất từ LLM">
      <div className="live-panel-header">
        <strong><Sparkles size={15} /> Trợ lý LLM</strong>
        <div>
          <button type="button" onClick={onToggleSound} aria-label={soundOn ? "Tắt âm báo" : "Bật âm báo"}
            title={soundOn ? "Tắt âm báo" : "Bật âm báo"}>
            {soundOn ? <Bell size={15} /> : <BellOff size={15} />}
          </button>
          <button type="button" onClick={onClose} aria-label="Đóng panel LLM"><X size={16} /></button>
        </div>
      </div>
      <StatusBar status={state.status} isHost={state.isHost} actions={live} asrRunning={asrRunning} />
      <div className="live-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "proposals"} onClick={() => setTab("proposals")}>
          Đề xuất {pendingCount > 0 && <span className="live-count">{pendingCount}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>
          Lịch sử
        </button>
      </div>
      <div className="live-panel-body">
        {tab === "proposals" && (cards.length ? cards.map((card) => (
          <LiveProposalCard
            key={card.id}
            card={card}
            meetingId={meetingId}
            isHost={state.isHost}
            isNew={Date.now() - Date.parse(card.createdAt || 0) < NEW_WINDOW_MS}
            focused={focusCardId === card.id}
            actions={live}
            onSeekSegment={onSeekSegment}
          />
        )) : <p className="live-empty">LLM chưa đưa ra đề xuất nào. Kết quả sẽ hiện ở đây khi có.</p>)}
        {tab === "timeline" && <RunTimeline runs={state.runs} />}
      </div>
    </aside>
  );
}
