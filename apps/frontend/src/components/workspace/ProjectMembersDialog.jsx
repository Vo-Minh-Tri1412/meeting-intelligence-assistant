import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Crown, MessageCircle, X } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";
import { transferAdmin, projectsError } from "../../service/projectsApi";
import { dmConversationId } from "../comms/commsModel.mjs";
import UserAvatar from "../shell/UserAvatar";

/**
 * Who is in the project. Only the Admin is labelled; the Admin also sees pending invitations and can
 * hand the Admin role to a member (and then becomes a regular member).
 */
export default function ProjectMembersDialog({ project, myEmail, onClose, onMessage, onChanged }) {
  const t = useT();
  const [confirmEmail, setConfirmEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handOver = async (email) => {
    setBusy(true);
    setError("");
    try {
      await transferAdmin(project.id, email);
      await onChanged?.();
      onClose();
    } catch (err) {
      setError(projectsError(err));
    } finally {
      setBusy(false);
    }
  };

  const members = [...(project.members || [])].sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin));
  const pending = project.pendingMembers || [];

  const row = (member, isPending = false) => {
    const isMe = String(member.email || "").toLowerCase() === myEmail;
    return (
      <div key={member.id || member.email} className="member-row">
        <UserAvatar email={member.email} name={member.name} avatarVersion={member.avatarVersion}
          profileColor={member.profileColor} size={36} />
        <span className="member-row-main">
          <strong>
            {member.name}{isMe ? ` ${t("(You)")}` : ""}
            {member.isAdmin && <span className="admin-badge">{t("Admin")}</span>}
            {isPending && <span className="pending-badge">{t("Pending")}</span>}
          </strong>
          {(member.responsibility || member.email) && (
            <small title={member.email || ""}>{member.responsibility || member.email}</small>
          )}
        </span>
        {!isPending && member.email && !isMe && (
          <button type="button" className="chat-icon-btn" title={t("Message {name}", { name: member.name })}
            onClick={() => { onClose(); onMessage(dmConversationId(myEmail, member.email)); }}>
            <MessageCircle size={15} />
          </button>
        )}
        {project.isAdmin && !isPending && !member.isAdmin && member.email && (
          confirmEmail === member.email ? (
            <span className="notif-actions">
              <button type="button" className="notif-accept" disabled={busy} onClick={() => handOver(member.email)}>
                {t("Confirm")}
              </button>
              <button type="button" className="notif-decline" disabled={busy} onClick={() => setConfirmEmail("")}>
                {t("Cancel")}
              </button>
            </span>
          ) : (
            <button type="button" className="chat-icon-btn" title={t("Make admin")}
              onClick={() => setConfirmEmail(member.email)}>
              <Crown size={15} />
            </button>
          )
        )}
      </div>
    );
  };

  // Portal to <body>: .workspace-view-content has will-change:transform, which would otherwise
  // trap this fixed backdrop inside the content block instead of dimming the whole page.
  return createPortal(
    <div className="workspace-modal-backdrop beside-sidebar" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="meeting-modal" role="dialog" aria-label={t("Members")}>
        <button type="button" className="modal-close" onClick={onClose} aria-label={t("Close")}><X size={17} /></button>
        <h2>{t("Members")} · {project.name}</h2>
        {confirmEmail && (
          <p>{t("You will become a regular member and can no longer edit this project.")}</p>
        )}
        <div className="members-list">
          {members.map((m) => row(m))}
          {pending.map((m) => row(m, true))}
        </div>
        {error && <p className="chat-error" role="alert">{error}</p>}
      </div>
    </div>,
    document.body,
  );
}
