import { MessageCircle } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { useComms } from "./CommsProvider";
import ChatThread from "./ChatThread";
import ConversationList from "./ConversationList";

/** Full Messages page: conversations on the left, the open thread on the right. */
export default function MessagesPage() {
  const { t } = useI18n();
  const { activeId, setActiveId } = useComms();
  return (
    <section className="messages-page">
      <ConversationList activeId={activeId} onSelect={setActiveId} />
      {activeId
        ? <ChatThread conversationId={activeId} />
        : (
          <div className="messages-placeholder">
            <MessageCircle size={28} />
            <p>{t("Pick a conversation")}</p>
          </div>
        )}
    </section>
  );
}
