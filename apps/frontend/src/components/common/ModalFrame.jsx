import { useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { gsap } from "gsap";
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
  const closingRef = useRef(false);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open && !closingRef.current) {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        dialog.close();
        return;
      }
      closingRef.current = true;
      gsap.to(dialog.querySelector(".modal-box"), {
        opacity: 0,
        y: 12,
        scale: 0.98,
        duration: 0.2,
        ease: "power2.in",
        onComplete: () => {
          closingRef.current = false;
          dialog.close();
        },
      });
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

  useLayoutEffect(() => {
    if (!open || !dialogRef.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const context = gsap.context(() => {
      gsap.fromTo(".modal-box",
        { opacity: 0, y: 22, scale: 0.96 },
        { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: "back.out(1.35)" },
      );
    }, dialogRef.current);
    return () => context.revert();
  }, [open]);

  const handleCancel = (e) => {
    e.preventDefault();
    if (!closeDisabled) onCloseRef.current?.();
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
      <form
        method="dialog"
        className="modal-backdrop"
        onSubmit={(event) => {
          event.preventDefault();
          if (!closeDisabled) onCloseRef.current?.();
        }}
      >
        <button type="submit" aria-label={t("Close dialog")} disabled={closeDisabled} tabIndex={-1}>
          {t("close")}
        </button>
      </form>
    </dialog>
  );
}
