import { useState } from "react";
import { Search, Users } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { useComms } from "./CommsProvider";
import { initialsOf, timeAgo } from "./commsModel.mjs";

/** Project groups first, then people you share a project with. */
export default function ConversationList({ activeId, onSelect }) {
  const { t } = useI18n();
  const { conversations } = useComms();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = conversations.filter((c) => !q || String(c.title).toLowerCase().includes(q));
  const groups = visible.filter((c) => c.kind === "project");
  const people = visible.filter((c) => c.kind === "dm");

  const row = (c) => (
    <button
      key={c.id}
      type="button"
      className={`chat-row ${activeId === c.id ? "is-active" : ""} ${c.unread ? "is-unread" : ""}`}
      onClick={() => onSelect(c.id)}
    >
      <span className={`chat-avatar ${c.kind === "project" ? "is-group" : ""}`}>
        {c.kind === "project" ? <Users size={14} /> : initialsOf(c.title)}
      </span>
      <span className="chat-row-main">
        <span className="chat-row-top">
          <strong>{c.title}</strong>
          {c.lastMessage && <small>{timeAgo(c.lastMessage.createdAt, t)}</small>}
        </span>
        <span className="chat-row-preview">{c.lastMessage?.text || t("No messages yet")}</span>
      </span>
      {c.unread > 0 && <b className="chat-badge">{c.unread > 99 ? "99+" : c.unread}</b>}
    </button>
  );

  return (
    <div className="chat-list">
      <label className="chat-search">
        <Search size={14} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search")} />
      </label>
      {!conversations.length && <p className="chat-empty">{t("Join or create a project to start chatting.")}</p>}
      {groups.length > 0 && <p className="chat-section">{t("Project groups")}</p>}
      {groups.map(row)}
      {people.length > 0 && <p className="chat-section">{t("Direct messages")}</p>}
      {people.map(row)}
    </div>
  );
}
