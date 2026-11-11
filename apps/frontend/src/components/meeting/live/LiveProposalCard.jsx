import { useState } from "react";
import {
  AlertTriangle, Calendar, Check, CheckCircle2, Clock, History, ListTodo, MapPin,
  Pencil, Quote, RotateCcw, User, Users, X,
} from "lucide-react";
import { ProposalCard } from "../../media/ProposalReviewList";

const OPERATION_LABEL = {
  create_task: "Tạo task",
  update_task: "Cập nhật task",
  cancel_task: "Hủy task",
  create_event: "Đặt lịch hẹn",
  update_event: "Dời lịch hẹn",
  cancel_event: "Hủy lịch hẹn",
};

const EMPTY_SET = new Set();

function formatWhen(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleString("vi-VN", {
    weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

export default function LiveProposalCard({
  card, meetingId, isHost, isNew, focused, actions, onSeekSegment,
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [overlap, setOverlap] = useState(null);
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const p = card.proposal || {};
  const isEvent = String(p.operation || "").endsWith("_event");
  const refs = (p.source_refs || []).filter((r) => r?.segment_id);

  const run = async (fn) => {
    setBusy(true);
    setMessage("");
    const res = await fn();
    setBusy(false);
    if (res?.conflicts?.length) setOverlap(res.conflicts);
    else if (!res?.ok) setMessage(res?.message || "Không thực hiện được.");
    else setOverlap(null);
    return res;
  };

  const classes = [
    "live-card", `live-card--${card.status}`,
    isNew ? "live-card--new" : "", focused ? "live-card--focus" : "",
  ].filter(Boolean).join(" ");

  return (
    <article className={classes} data-card-id={card.id}>
      <header className="live-card-head">
        <span className={`live-op ${isEvent ? "live-op--event" : "live-op--task"}`}>
          {isEvent ? <Calendar size={12} /> : <ListTodo size={12} />}
          {OPERATION_LABEL[p.operation] || p.operation}
        </span>
        {isNew && card.status === "pending" && <span className="live-tag live-tag--new">Mới</span>}
        {card.version > 1 && (
          <button type="button" className="live-tag live-tag--updated" onClick={() => setShowHistory((v) => !v)}
            title="Xem các phiên bản trước">
            <History size={11} /> Đã cập nhật v{card.version}
          </button>
        )}
        {card.status === "applied" && <span className="live-tag live-tag--applied"><CheckCircle2 size={11} /> Đã áp dụng</span>}
        {card.status === "dismissed" && <span className="live-tag">Đã bỏ qua</span>}
      </header>

      <button type="button" className="live-card-title" disabled={!refs.length}
        onClick={() => refs[0] && onSeekSegment(refs[0].segment_id)}
        title={refs.length ? "Xem đoạn transcript làm căn cứ" : undefined}>
        {p.title}
      </button>

      <ul className="live-card-meta">
        {isEvent && p.start && <li><Clock size={12} /> {formatWhen(p.start)}{p.end ? ` → ${formatWhen(p.end).split(" ").pop()}` : ""}</li>}
        {!isEvent && p.deadline && <li><Clock size={12} /> Hạn: {formatWhen(p.deadline)}</li>}
        {!isEvent && p.owner && <li><User size={12} /> {p.owner}</li>}
        {isEvent && p.participants?.length > 0 && <li><Users size={12} /> {p.participants.join(", ")}</li>}
        {isEvent && p.location && <li><MapPin size={12} /> {p.location}</li>}
      </ul>
      {p.description && <p className="live-card-desc">{p.description}</p>}

      {p.status === "needs_clarification" && (
        <p className="live-warn"><AlertTriangle size={12} /> Cần làm rõ: {(p.missing_fields || []).join(", ") || "thiếu thông tin"}</p>
      )}
      {card.status === "pending" && (overlap || card.conflicts || []).length > 0 && (
        <div className="live-warn">
          <AlertTriangle size={12} /> Trùng lịch với:
          {(overlap || card.conflicts).map((c) => <span key={c.id}> “{c.title}” ({formatWhen(c.start)})</span>)}
        </div>
      )}

      {refs.length > 0 && (
        <div className="live-refs">
          {refs.slice(0, 3).map((r) => (
            <button type="button" key={`${r.segment_id}-${r.revision}`} onClick={() => onSeekSegment(r.segment_id)}>
              <Quote size={10} /> {r.quote || "Xem trong transcript"}
            </button>
          ))}
        </div>
      )}

      {showHistory && card.history?.length > 0 && (
        <ol className="live-history">
          {[...card.history].reverse().map((h) => (
            <li key={h.version}>v{h.version}: {h.proposal?.title} {h.proposal?.start ? `· ${formatWhen(h.proposal.start)}` : ""}</li>
          ))}
        </ol>
      )}

      {message && <p className="live-error" role="alert">{message}</p>}

      {card.status === "pending" && isHost && !editing && (
        <div className="live-card-actions">
          <button type="button" className="live-btn live-btn--primary" disabled={busy}
            onClick={() => run(() => actions.quickApply(card, { allowOverlap: Boolean(overlap) }))}>
            <Check size={13} /> {overlap ? "Vẫn áp dụng" : "Áp dụng"}
          </button>
          <button type="button" className="live-btn" disabled={busy} onClick={() => setEditing(true)}>
            <Pencil size={13} /> Chỉnh sửa
          </button>
          <button type="button" className="live-btn live-btn--ghost" disabled={busy}
            onClick={() => run(() => actions.dismiss(card.id))}>
            <X size={13} /> Bỏ qua
          </button>
        </div>
      )}
      {card.status === "pending" && !isHost && <p className="live-note">Chờ host duyệt</p>}
      {card.status === "dismissed" && isHost && (
        <button type="button" className="live-btn live-btn--ghost" disabled={busy} onClick={() => run(() => actions.restore(card.id))}>
          <RotateCcw size={13} /> Hoàn tác
        </button>
      )}

      {editing && card.status === "pending" && (
        <div className="live-edit">
          <ProposalCard
            proposal={p}
            appliedIds={EMPTY_SET}
            canApprove
            sourceMeetingId={meetingId}
            onSeekSegment={onSeekSegment}
            onApplied={() => run(() => actions.markApplied(card.id)).then(() => setEditing(false))}
            onDismiss={() => setEditing(false)}
          />
        </div>
      )}
    </article>
  );
}
