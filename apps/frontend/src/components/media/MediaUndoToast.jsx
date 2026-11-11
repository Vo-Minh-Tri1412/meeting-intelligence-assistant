import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { RotateCcw, Trash2, X } from "lucide-react";
import { mediaError, restoreMedia } from "../../service/mediaApi";
import { emitMediaTrash, onMediaTrash, secondsLeft, trashLabel } from "../../service/mediaTrash";

/** Bottom toast after deleting media: countdown + "Hoàn tác" until the server purges the files. */
export default function MediaUndoToast() {
  const [notice, setNotice] = useState(null); // { ids, titles, undoUntil, state, message }
  const [now, setNow] = useState(Date.now());

  useEffect(() => onMediaTrash((event) => {
    if (event.kind === "trashed") setNotice({ ...event, state: "undoable" });
  }), []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [notice]);

  const left = notice ? secondsLeft(notice.undoUntil, now) : 0;
  useEffect(() => {
    if (!notice) return undefined;
    if (notice.state === "undoable" && left === 0) setNotice(null);
    if (notice.state !== "undoable" && notice.state !== "restoring") {
      const timer = setTimeout(() => setNotice(null), 3000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [notice, left]);

  const undo = async () => {
    const { ids } = notice;
    setNotice((current) => ({ ...current, state: "restoring" }));
    try {
      await restoreMedia(ids);
      emitMediaTrash("restored", { ids });
      setNotice((current) => ({ ...current, state: "restored" }));
    } catch (error) {
      setNotice((current) => ({ ...current, state: "error", message: mediaError(error) }));
    }
  };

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
            <span className="min-w-0 flex-1 truncate">
              {notice.state === "restored" ? "Đã khôi phục media."
                : notice.state === "error" ? notice.message
                  : trashLabel(notice.titles)}
            </span>
            {(notice.state === "undoable" || notice.state === "restoring") && (
              <button type="button" className="btn btn-sm btn-primary" disabled={notice.state === "restoring"} onClick={undo}>
                Hoàn tác {notice.state === "undoable" ? `(${left}s)` : "…"}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label="Đóng" onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
