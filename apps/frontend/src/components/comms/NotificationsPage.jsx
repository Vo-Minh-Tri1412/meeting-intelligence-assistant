import { useState } from "react";
import { BellOff } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "../../i18n/I18nProvider";
import { useComms } from "./CommsProvider";
import NotificationItem from "./NotificationItem";
import { notificationGroup } from "./commsModel.mjs";

const FILTERS = ["all", "unread", "projects", "tasks", "schedule"];

export default function NotificationsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const comms = useComms();
  const [filter, setFilter] = useState("all");
  const labels = {
    all: t("All"), unread: t("Unread"), projects: t("Projects"), tasks: t("Tasks"), schedule: t("Schedule"),
  };
  const items = comms.notifications.filter((n) => (
    filter === "all" || (filter === "unread" ? !n.readAt : notificationGroup(n.type) === filter)
  ));

  const openItem = (item) => {
    if (!item.readAt) comms.markRead([item.id]);
    if (item.link) navigate(item.link);
  };

  return (
    <section className="notif-page">
      <div className="notif-page-bar">
        <div className="notif-filters" role="tablist">
          {FILTERS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={filter === key}
              className={filter === key ? "is-active" : ""} onClick={() => setFilter(key)}>
              {labels[key]}
              {key === "unread" && comms.unreadNotifications > 0 && <b>{comms.unreadNotifications}</b>}
            </button>
          ))}
        </div>
        {comms.unreadNotifications > 0 && (
          <button type="button" className="link-button" onClick={() => comms.markRead()}>{t("Mark all read")}</button>
        )}
      </div>
      <div className="notif-page-list">
        {items.length
          ? items.map((n) => <NotificationItem key={n.id} item={n} onOpen={openItem} />)
          : (
            <div className="messages-placeholder">
              <BellOff size={26} />
              <p>{t("Nothing here yet.")}</p>
            </div>
          )}
      </div>
    </section>
  );
}
