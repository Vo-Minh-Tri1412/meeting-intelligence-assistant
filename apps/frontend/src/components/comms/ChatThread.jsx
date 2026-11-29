import { useEffect, useRef, useState } from "react";
import { ArrowLeft, SendHorizontal, Users } from "lucide-react";
import { listMessages, sendMessage, commsError } from "../../service/commsApi";
import { useI18n } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { useComms } from "./CommsProvider";
import { initialsOf, mergeMessages, withSenderBreaks } from "./commsModel.mjs";
import UserAvatar from "../shell/UserAvatar";

/** One conversation: messages + composer. Used by the drawer and the Messages page. */
export default function ChatThread({ conversationId, onBack, profiles = {} }) {
  const { t } = useI18n();
  const comms = useComms();
  const [messages, setMessages] = useState([]);
  const [conversation, setConversation] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef(null);
  const summary = comms.conversations.find((c) => c.id === conversationId);

  useEffect(() => {
    let alive = true;
    setMessages([]);
    setError("");
    listMessages(conversationId)
      .then((data) => { if (alive) { setMessages(data.messages || []); setConversation(data.conversation); } })
      .catch((err) => alive && setError(commsError(err)));
    comms.setViewing(conversationId);
    const stop = comms.onMessage((message) => {
      if (message.conversationId === conversationId) setMessages((list) => mergeMessages(list, [message]));
    });
    return () => { alive = false; stop(); comms.setViewing(""); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const send = async (event) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError("");
    try {
      const message = await sendMessage(conversationId, text);
      setMessages((list) => mergeMessages(list, [message]));
      setDraft("");
    } catch (err) {
      setError(commsError(err));
    } finally {
      setSending(false);
    }
  };

  const title = summary?.title || conversation?.title || "";
  const isGroup = (summary?.kind || conversation?.kind) === "project";
  const time = (iso) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="chat-thread">
      <header className="chat-thread-head">
        {onBack && (
          <button type="button" className="chat-icon-btn" onClick={onBack} aria-label={t("Back")}>
            <ArrowLeft size={16} />
          </button>
        )}
        <span className={`chat-avatar ${isGroup ? "is-group" : ""}`}>
          {isGroup ? <Users size={14} /> : initialsOf(title)}
        </span>
        <strong className="chat-thread-title">{title}</strong>
      </header>

      <div className="chat-messages" ref={listRef}>
        {!messages.length && !error && <p className="chat-empty">{t("No messages yet. Say hi!")}</p>}
        {withSenderBreaks(messages).map((m) => {
          const senderEmail = String(m.senderEmail || "").toLowerCase();
          const mine = senderEmail === String(comms.me).toLowerCase();
          const profile = profiles[senderEmail];
          const senderName = profile?.name || m.senderName || senderEmail.split("@")[0];
          return (
            <div key={m.id} className={`chat-message ${mine ? "is-mine" : ""}`}>
              {m.showSender ? (
                <UserAvatar email={senderEmail} name={senderName} avatarVersion={profile?.avatarVersion}
                  profileColor={profile?.profileColor} size={28} className="chat-message-avatar" />
              ) : <span className="chat-message-avatar-spacer" aria-hidden="true" />}
              <div className="chat-message-content">
                {m.showSender && <span className="chat-sender">{senderName}</span>}
                <div className="chat-bubble" title={new Date(m.createdAt).toLocaleString(uiLocale())}>
                  <span className="chat-text">{m.text}</span>
                </div>
                <span className="chat-time">{time(m.createdAt)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {error && <p className="chat-error" role="alert">{error}</p>}
      <form className="chat-composer" onSubmit={send}>
        <textarea
          rows={1}
          value={draft}
          maxLength={2000}
          placeholder={t("Write a message…")}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
          }}
        />
        <button type="submit" className="chat-send" disabled={!draft.trim() || sending} aria-label={t("Send")}>
          <SendHorizontal size={16} />
        </button>
      </form>
    </div>
  );
}
