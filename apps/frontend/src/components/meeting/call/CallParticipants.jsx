import { useState } from "react";
import { Crown, Hourglass, Mic, MicOff, Shield, ShieldOff } from "lucide-react";
import { useT } from "../../../i18n/I18nProvider";
import UserAvatar from "../../shell/UserAvatar";

/**
 * Who is in the call and whose microphone is open. The host can turn a microphone off and make
 * someone a moderator (moderators can also turn microphones off).
 */
export default function CallParticipants({ people, status, canModerate, isHost, speakingEmails, onRevoke, onModerator }) {
  const t = useT();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = async (key, fn) => {
    setBusy(key); setError("");
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(""); }
  };
  const used = (status?.mic_on || []).length;
  const capacity = status?.mic_capacity || 0;

  return (
    <div className="call-people">
      <p className="call-people-summary">
        {t("{used} / {capacity} microphones open", { used, capacity })}
      </p>
      {people.map((p) => {
        const isTalking = Boolean(p.connected && p.micOn && speakingEmails?.has(p.email));
        return (
        <div key={p.email} className={`call-person ${p.connected ? "" : "is-offline"} ${isTalking ? "is-speaking" : ""}`}>
          <UserAvatar email={p.email} name={p.name} avatarVersion={p.avatarVersion} profileColor={p.profileColor} size={32} />
          <span className="call-person-main">
            <strong>
              {p.name}{p.isMe ? ` ${t("(You)")}` : ""}
              {p.isHost && <span className="admin-badge"><Crown size={10} /> {t("Host")}</span>}
              {p.isModerator && !p.isHost && <span className="pending-badge">{t("Moderator")}</span>}
            </strong>
            <small>
              {!p.connected ? t("Not in the call")
                : p.waiting ? t("Waiting for a free microphone")
                  : isTalking ? t("Talking")
                    : p.micOn ? t("Microphone on") : t("Microphone off")}
            </small>
          </span>
          <span className={`call-mic-state ${p.micOn ? "is-on" : ""}`}>
            {p.waiting ? <Hourglass size={15} /> : p.micOn ? <Mic size={15} /> : <MicOff size={15} />}
          </span>
          {canModerate && !p.isMe && p.turnId && (p.micOn || p.waiting) && (
            <button type="button" className="chat-icon-btn" disabled={busy === p.email}
              title={t("Turn off microphone")} onClick={() => run(p.email, () => onRevoke(p.turnId))}>
              <MicOff size={15} />
            </button>
          )}
          {isHost && !p.isMe && !p.isHost && p.connected && (
            <button type="button" className="chat-icon-btn" disabled={busy === `m:${p.email}`}
              title={p.isModerator ? t("Remove moderator") : t("Make moderator")}
              onClick={() => run(`m:${p.email}`, () => onModerator(p.email, !p.isModerator))}>
              {p.isModerator ? <ShieldOff size={15} /> : <Shield size={15} />}
            </button>
          )}
        </div>
        );
      })}
      {error && <p className="chat-error" role="alert">{error}</p>}
    </div>
  );
}
