import { Check, Lock, Users } from "lucide-react";
import UserAvatar from "../shell/UserAvatar";
import { useI18n } from "../../i18n/I18nProvider";

/**
 * Who a new task is for.
 * - Personal task: always you (one fixed entry).
 * - Project task: any number of members; nobody selected = "Unassigned" (every member sees it).
 * `people`: [{ value: "Name <email>", name, email, isMe, avatarVersion, profileColor }].
 */
export default function AssigneePicker({ personal, people, selected, onChange }) {
  const { t } = useI18n();
  const chosen = new Set(selected);
  const toggle = (value) => {
    const next = new Set(chosen);
    if (next.has(value)) next.delete(value); else next.add(value);
    onChange(people.filter((p) => next.has(p.value)).map((p) => p.value)); // keep roster order
  };

  if (personal) {
    const me = people.find((p) => p.isMe) || people[0];
    return (
      <div className="assignee-field">
        <span className="assignee-label">{t("Assignee")}</span>
        <div className="assignee-fixed">
          {me && <UserAvatar email={me.email} name={me.name} avatarVersion={me.avatarVersion} profileColor={me.profileColor} size={26} />}
          <span className="assignee-fixed-name">{me ? `${me.name} ${t("(You)")}` : t("(You)")}</span>
          <Lock size={13} aria-hidden="true" />
        </div>
        <small className="assignee-hint">{t("Personal tasks are always assigned to you.")}</small>
      </div>
    );
  }

  return (
    <div className="assignee-field">
      <span className="assignee-label" id="assignee-label">
        {t("Assignees")}
        {chosen.size > 0 && <span className="assignee-count">{chosen.size}</span>}
      </span>
      <div className="assignee-list" role="group" aria-labelledby="assignee-label">
        <button type="button" className={`assignee-option ${chosen.size === 0 ? "is-on" : ""}`}
          aria-pressed={chosen.size === 0} onClick={() => onChange([])}>
          <span className="assignee-everyone"><Users size={14} /></span>
          <span className="assignee-option-name">{t("Unassigned")}</span>
          <span className="assignee-tick"><Check size={12} strokeWidth={3} /></span>
        </button>
        {people.map((p) => (
          <button key={p.value} type="button" className={`assignee-option ${chosen.has(p.value) ? "is-on" : ""}`}
            aria-pressed={chosen.has(p.value)} onClick={() => toggle(p.value)}>
            <UserAvatar email={p.email} name={p.name} avatarVersion={p.avatarVersion} profileColor={p.profileColor} size={26} />
            <span className="assignee-option-name">{p.name}{p.isMe ? ` ${t("(You)")}` : ""}</span>
            <span className="assignee-tick"><Check size={12} strokeWidth={3} /></span>
          </button>
        ))}
      </div>
      <small className="assignee-hint">
        {chosen.size === 0
          ? t("Everyone in the project will see this task.")
          : t("Only you and the selected people will see this task. They get a notification.")}
      </small>
    </div>
  );
}
