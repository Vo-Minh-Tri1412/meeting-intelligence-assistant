import { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Maximize2, X } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { useComms } from "./CommsProvider";
import ChatThread from "./ChatThread";
import ConversationList from "./ConversationList";

/** Quick chat panel sliding in from the right; "expand" opens the full Messages page. */
export default function ChatDrawer({ onExpand }) {
  const { t } = useI18n();
  const comms = useComms();
  const { drawerOpen, activeId, setActiveId, closeChat } = comms;

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (event) => { if (event.key === "Escape") closeChat(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, closeChat]);

  return (
    <AnimatePresence>
      {drawerOpen && (
        <motion.aside
          className="chat-drawer"
          role="dialog"
          aria-label={t("Messages")}
          initial={{ x: 40, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 40, opacity: 0 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
        >
          <header className="chat-drawer-head">
            <strong>{t("Messages")}</strong>
            <span>
              <button type="button" className="chat-icon-btn" title={t("Open full page")}
                onClick={() => { closeChat(); onExpand?.(activeId); }}>
                <Maximize2 size={15} />
              </button>
              <button type="button" className="chat-icon-btn" title={t("Close")} onClick={closeChat}>
                <X size={16} />
              </button>
            </span>
          </header>
          {activeId
            ? <ChatThread conversationId={activeId} onBack={() => setActiveId("")} />
            : <ConversationList activeId={activeId} onSelect={setActiveId} />}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
