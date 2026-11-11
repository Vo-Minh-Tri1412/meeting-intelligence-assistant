import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";

/**
 * ModalFrame — accessible dialog wrapper using DaisyUI modal styling.
 * Closes via Esc, close button, or backdrop click, and restores focus on close.
 *
 * @param {{ open: boolean, onClose: () => void, title: string, titleId: string, children: React.ReactNode, closeDisabled?: boolean }} props
 */
export default function ModalFrame({ open, onClose, title, titleId, children, closeDisabled = false }) {
  const t = useT();
  const dialogRef = useRef(null);
  const returnFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const handleClose = () => {
      onCloseRef.current?.();
      const target = returnFocusRef.current;
      if (target?.isConnected) target.focus();
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, []);

  const handleCancel = (e) => {
    if (closeDisabled) e.preventDefault();
  };

  return (
    <dialog ref={dialogRef} className="modal modal-bottom sm:modal-middle" aria-labelledby={titleId} onCancel={handleCancel}>
      <div className="modal-box rounded-2xl p-0">
        <div className="flex items-center justify-between border-b border-base-300 px-5 py-4">
          <h2 id={titleId} className="text-lg font-semibold text-base-content">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={closeDisabled}
            aria-label={t("Close dialog")}
            className="btn btn-ghost btn-circle btn-sm"
          >
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="px-5 py-4">{open && children}</div>
      </div>
      <form method="dialog" className="modal-backdrop">
        <button type="submit" aria-label={t("Close dialog")} disabled={closeDisabled} tabIndex={-1}>
          {t("close")}
        </button>
      </form>
    </dialog>
  );
}
