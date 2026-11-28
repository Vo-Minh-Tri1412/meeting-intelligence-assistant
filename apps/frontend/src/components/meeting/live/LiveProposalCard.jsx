import { useState } from "react";
import {
  AlertTriangle, Calendar, Check, CheckCircle2, Clock, History, ListTodo, MapPin,
  Pencil, Quote, RotateCcw, User, Users, X,
} from "lucide-react";
import { ProposalCard } from "../../proposals/ProposalReviewList";
import { useT } from "../../../i18n/I18nProvider";
import { t as i18nT } from "../../../i18n/I18nProvider";

const OPERATION_LABEL = {
  create_task: "Create task",
  update_task: "Update task",
  cancel_task: "Cancel task",
  create_event: "Schedule event",
  update_event: "Reschedule event",
  cancel_event: "Cancel event",
};

const EMPTY_SET = new Set();
const FIELD_LABELS = {
  owner: "Assignee",
  deadline: "Due date",
  start: "Start time",
  end: "End time",
  end_after_start: "End time",
  participants: "Participants",
  location: "Location",
  target_id: "Item to change",
  validated_clock: "Proposed time",
};

function formatWhen(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleString("vi-VN", {
    weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

export default function LiveProposalCard({
  card, meetingId, isHost, isNew, focused, actions, onOpenSaved,
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [overlap, setOverlap] = useState(null);
  const [editingVersion, setEditingVersion] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const p = card.proposal || {};
  const detailsToConfirm = [...new Set((p.missing_fields || []).flatMap((field) => FIELD_LABELS[field] || []))];
  const editing = editingVersion === (card.version ?? 1) && !card.needsRecheck;
  const isEvent = String(p.operation || "").endsWith("_event");
  // What was said that led to this proposal (the transcript itself is never shown).
  const quotes = [...new Set((p.source_refs || []).map((r) => String(r?.quote || "").trim()).filter(Boolean))];

  const run = async (fn) => {
    setBusy(true);
    setMessage("");
    const res = await fn();
    setBusy(false);
    if (res?.conflicts?.length) setOverlap(res.conflicts);
    else if (!res?.ok) setMessage(res?.message ? i18nT(res.message) : i18nT("That didn't work."));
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
          {i18nT(OPERATION_LABEL[p.operation] || p.operation)}
        </span>
        {isNew && card.status === "pending" && <span className="live-tag live-tag--new">{t("New")}</span>}
        {card.version > 1 && (
          <button type="button" className="live-tag live-tag--updated" onClick={() => setShowHistory((v) => !v)}
            title={t("View earlier versions")}>
            <History size={11} /> {t("Updated v")}{card.version}
          </button>
        )}
        {card.status === "applied" && <span className="live-tag live-tag--applied"><CheckCircle2 size={11} /> {t("Applied")}</span>}
        {card.status === "dismissed" && <span className="live-tag">{t("Dismissed")}</span>}
      </header>

      <p className="live-card-title">{p.title}</p>

      <ul className="live-card-meta">
        {isEvent && p.start && <li><Clock size={12} /> {formatWhen(p.start)}{p.end ? ` → ${formatWhen(p.end).split(" ").pop()}` : ""}</li>}
        {!isEvent && p.deadline && <li><Clock size={12} /> {t("Due:")} {formatWhen(p.deadline)}</li>}
        {!isEvent && p.owner && <li><User size={12} /> {p.owner}</li>}
        {isEvent && p.participants?.length > 0 && <li><Users size={12} /> {p.participants.join(", ")}</li>}
        {isEvent && p.location && <li><MapPin size={12} /> {p.location}</li>}
      </ul>
      {p.description && <p className="live-card-desc">{p.description}</p>}

      {p.status === "needs_clarification" && (
        <p className="live-warn"><AlertTriangle size={12} /> {detailsToConfirm.length
          ? t("Please confirm {details}.", { details: detailsToConfirm.map((label) => t(label)).join(", ") })
          : t("Please check the details before saving.")}</p>
      )}
      {card.needsRecheck && (
        <p className="live-warn"><AlertTriangle size={12} /> {t("The transcript evidence needs to be checked again before approval.")}</p>
      )}
      {card.status === "pending" && (overlap || card.conflicts || []).length > 0 && (
        <div className="live-warn">
          <AlertTriangle size={12} /> {t("Conflicts with:")}
          {(overlap || card.conflicts).map((c) => <span key={c.id}> “{c.title}” ({formatWhen(c.start)})</span>)}
        </div>
      )}

      {quotes.length > 0 && (
        <details className="live-refs">
          <summary>{t("What was said")}</summary>
          {quotes.slice(0, 2).map((quote) => (
            <q key={quote} title={quote}><Quote size={10} /> {quote}</q>
          ))}
        </details>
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
          <button type="button" className="live-btn live-btn--primary" disabled={busy || Boolean(card.needsRecheck)}
            onClick={() => run(() => actions.quickApply(card, { allowOverlap: Boolean(overlap) }))}>
            <Check size={13} /> {overlap ? i18nT("Apply anyway") : i18nT("Apply")}
          </button>
          <button type="button" className="live-btn" disabled={busy || Boolean(card.needsRecheck)}
            onClick={() => setEditingVersion(card.version ?? 1)}>
            <Pencil size={13} /> {t("Edit")}
          </button>
          <button type="button" className="live-btn live-btn--ghost" disabled={busy}
            onClick={() => run(() => actions.dismiss(card.id))}>
            <X size={13} /> {t("Dismiss")}
          </button>
        </div>
      )}
      {card.status === "pending" && !isHost && <p className="live-note">{t("Waiting for host approval")}</p>}
      {card.status === "applied" && card.appliedItemId && onOpenSaved && (
        <button type="button" className="live-btn" onClick={() => onOpenSaved(card)}>
          {t(card.appliedKind === "event" ? "Open calendar item" : "Open saved task")}
        </button>
      )}
      {card.status === "dismissed" && isHost && (
        <button type="button" className="live-btn live-btn--ghost" disabled={busy} onClick={() => run(() => actions.restore(card.id))}>
          <RotateCcw size={13} /> {t("Undo")}
        </button>
      )}

      {editing && card.status === "pending" && (
        <div className="live-edit">
          <ProposalCard
            proposal={p}
            appliedIds={EMPTY_SET}
            canApprove
            sourceMeetingId={meetingId}
            expectedCardVersion={editingVersion}
            onApplied={() => run(() => actions.markApplied(card.id)).then(() => setEditingVersion(null))}
            onReviewConflict={() => {
              setEditingVersion(null);
              setMessage(t("This proposal changed. Refresh and review the latest version."));
              actions.sync?.();
            }}
            onDismiss={() => setEditingVersion(null)}
          />
        </div>
      )}
    </article>
  );
}
