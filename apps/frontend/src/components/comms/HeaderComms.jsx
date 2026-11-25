import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Bell, MessageCircle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "../../i18n/I18nProvider";
import { useComms } from "./CommsProvider";
import NotificationItem from "./NotificationItem";

const badge = (n) => (n > 0 ? <b className="comms-badge">{n > 99 ? "99+" : n}</b> : null);

/** Header buttons: messages (opens the chat drawer) and notifications (dropdown). */
export default function HeaderComms({ onSeeAllNotifications }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const comms = useComms();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const openItem = (item) => {
    setOpen(false);
    if (!item.readAt) comms.markRead([item.id]);
    if (item.link) navigate(item.link);
  };

  return (
    <div className="header-comms" ref={rootRef}>
      <button type="button" className="icon-button" aria-label={t("Messages")} title={t("Messages")}
        onClick={() => (comms.drawerOpen ? comms.closeChat() : comms.openChat())}>
        <MessageCircle />
        {badge(comms.chatUnread)}
      </button>
      <button type="button" className="icon-button" aria-label={t("Notifications")} title={t("Notifications")}
        aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Bell />
        {badge(comms.unreadNotifications)}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className="notif-dropdown"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15 }}
          >
            <header>
              <strong>{t("Notifications")}</strong>
              {comms.unreadNotifications > 0 && (
                <button type="button" className="link-button" onClick={() => comms.markRead()}>
                  {t("Mark all read")}
                </button>
              )}
            </header>
            <div className="notif-list">
              {comms.notifications.length
                ? comms.notifications.slice(0, 7).map((n) => <NotificationItem key={n.id} item={n} onOpen={openItem} />)
                : <p className="chat-empty">{t("You're all caught up.")}</p>}
            </div>
            <button type="button" className="notif-see-all" onClick={() => { setOpen(false); onSeeAllNotifications?.(); }}>
              {t("See all")}
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
