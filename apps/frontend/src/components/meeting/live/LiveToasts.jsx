import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Eye, Sparkles, X } from "lucide-react";
import { useT } from "../../../i18n/I18nProvider";
import { t as i18nT } from "../../../i18n/I18nProvider";

const HIDE_AFTER_MS = 7000;

function Toast({ note, card, isHost, onView, onApply, onClose }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (hovered || busy || error) return undefined;
    const timer = window.setTimeout(() => onClose(note.key), HIDE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [hovered, busy, error, note.key, onClose]);

  const apply = async () => {
    setBusy(true);
    setError("");
    const res = await onApply(card);
    setBusy(false);
    if (res?.ok) onClose(note.key);
    else setError(res?.conflicts?.length ? i18nT("Schedule conflict — open the panel to review.") : (res?.message ? i18nT(res.message) : i18nT("Couldn't apply.")));
  };

  return (
    <motion.div
      layout
      className="live-toast"
      role="status"
      initial={{ opacity: 0, y: 24, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: -40, transition: { duration: 0.18 } }}
      transition={{ type: "spring", stiffness: 500, damping: 28 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="live-toast-icon"><Sparkles size={16} /></div>
      <div className="live-toast-body">
        <small>{note.change === "updated" ? i18nT("LLM updated a proposal") : i18nT("New LLM proposal")}</small>
        <strong>{note.title}</strong>
        {error && <span className="live-error">{error}</span>}
        <div className="live-toast-actions">
          <button type="button" className="live-btn" onClick={() => { onView(note.cardId); onClose(note.key); }}>
            <Eye size={13} /> {t("View")}
          </button>
          {isHost && card?.status === "pending" && (
            <button type="button" className="live-btn live-btn--primary" disabled={busy} onClick={apply}>
              <Check size={13} /> {t("Apply")}
            </button>
          )}
        </div>
      </div>
      <button type="button" className="live-toast-close" onClick={() => onClose(note.key)} aria-label={t("Dismiss notification")}>
        <X size={14} />
      </button>
    </motion.div>
  );
}

export default function LiveToasts({ live, onView, hidden = false }) {
  const { state } = live;
  const visible = hidden ? [] : state.notifications.slice(-3);
  return (
    <div className="live-toasts" aria-live="polite">
      <AnimatePresence initial={false}>
      {visible.map((note) => (
        <Toast
          key={note.key}
          note={note}
          card={state.cards[note.cardId]}
          isHost={state.isHost}
          onView={onView}
          onApply={live.quickApply}
          onClose={live.closeToast}
        />
      ))}
      </AnimatePresence>
    </div>
  );
}
