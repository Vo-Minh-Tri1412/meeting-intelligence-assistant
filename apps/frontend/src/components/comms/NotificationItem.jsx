import { useState } from "react";
import { Calendar, CheckCircle2, FolderKanban, Video } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";
import { projectsError } from "../../service/projectsApi";
import { useComms } from "./CommsProvider";
import { describeNotification, timeAgo } from "./commsModel.mjs";

const ICONS = { meeting_invite: Video };
const iconFor = (type) => ICONS[type]
  || (type.startsWith("task") ? CheckCircle2 : type.startsWith("event") ? Calendar : FolderKanban);
const when = (iso) => (iso ? new Date(iso).toLocaleString(uiLocale(), {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
}) : "");

/** One notification row; a still-open project invitation shows Accept / Decline. */
export default function NotificationItem({ item, onOpen }) {
  const { t } = useI18n();
  const comms = useComms();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const Icon = iconFor(item.type || "");
  const isInvite = item.type === "project_added" && comms?.pendingInviteIds?.has(item.projectId);

  const answer = async (event, accept) => {
    event.stopPropagation();
    setBusy(true);
    setError("");
    try {
      await comms.answerInvite(item.projectId, accept);
      if (!item.readAt) comms.markRead([item.id]);
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`notif-item ${item.readAt ? "" : "is-unread"}`}
      onClick={() => onOpen(item)}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(item); }}
    >
      <span className={`notif-icon notif-${(item.type || "").split("_")[0]}`}><Icon size={15} /></span>
      <span className="notif-text">
        {describeNotification(item, t, when)}
        {isInvite && (
          <span className="notif-actions">
            <button type="button" className="notif-accept" disabled={busy} onClick={(e) => answer(e, true)}>
              {t("Accept")}
            </button>
            <button type="button" className="notif-decline" disabled={busy} onClick={(e) => answer(e, false)}>
              {t("Decline")}
            </button>
          </span>
        )}
        {error && <span className="chat-error">{error}</span>}
      </span>
      <small className="notif-time">{timeAgo(item.createdAt, t)}</small>
    </div>
  );
}
