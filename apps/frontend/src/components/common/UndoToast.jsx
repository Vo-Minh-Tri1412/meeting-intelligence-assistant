import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { RotateCcw, Trash2, X } from "lucide-react";
import { onUndo, secondsLeft } from "../../service/undoBus";
import { t, tServerNow } from "../../i18n/translate.js";
import { useT } from "../../i18n/I18nProvider";

const undoError = (error) => tServerNow(error?.response?.data?.msg) || t("Couldn't undo. Please try again.");

/** Bottom toast with a countdown and "Undo" for deletes and cancellations (see service/undoBus). */
export default function UndoToast() {
  const t = useT();
  const [notice, setNotice] = useState(null); // { label, undo, restoredLabel, undoUntil, state, message }
  const [now, setNow] = useState(Date.now());

  useEffect(() => onUndo((next) => setNotice({ ...next, state: "undoable" })), []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [notice]);

  const left = notice ? secondsLeft(notice.undoUntil, now) : 0;
  useEffect(() => {
    if (!notice) return undefined;
    if (notice.state === "undoable" && left === 0) setNotice(null);
    if (notice.state === "restored" || notice.state === "error") {
      const timer = setTimeout(() => setNotice(null), 3000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [notice, left]);

  const undo = async () => {
    const current = notice;
    setNotice({ ...current, state: "restoring" });
    try {
      await current.undo();
      setNotice({ ...current, state: "restored" });
    } catch (error) {
      setNotice({ ...current, state: "error", message: undoError(error) });
    }
  };

  const text = notice?.state === "restored" ? notice.restoredLabel
    : notice?.state === "error" ? notice.message : notice?.label;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
      <AnimatePresence>
        {notice && (
          <motion.div
            key={notice.undoUntil}
            role="status"
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, transition: { duration: 0.15 } }}
            transition={{ type: "spring", stiffness: 480, damping: 32 }}
            className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-xl bg-neutral px-4 py-3 text-sm text-neutral-content shadow-xl"
          >
            {notice.state === "restored" ? <RotateCcw size={16} /> : <Trash2 size={16} />}
            <span className="min-w-0 flex-1 truncate">{t(text)}</span>
            {(notice.state === "undoable" || notice.state === "restoring") && (
              <button type="button" className="btn btn-sm btn-primary" disabled={notice.state === "restoring"} onClick={undo}>
                {t("Undo")} {notice.state === "undoable" ? `(${left}s)` : "…"}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label={t("Close")} onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
