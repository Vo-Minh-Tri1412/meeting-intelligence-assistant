import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Calendar, Check, ListTodo, SmilePlus, Sparkles, X } from "lucide-react";
import { useT } from "../../../i18n/I18nProvider";
import { formatDateTime } from "../../../lib/format";

const REACTIONS = {
  thumbs: ["👍", "Thumbs up"], idea: ["💡", "Good idea"], applause: ["👏", "Applause"],
  celebrate: ["🎉", "Celebrate"], heart: ["❤️", "Heart"],
};
const PRESENTATION_MS = 7000;
const REACTION_MS = 2800;

export function useRoomReactions(socketRef, meetingId, joinVersion, aiEnabled) {
  const [reaction, setReaction] = useState(null);
  const lastAccepted = useRef("");
  useEffect(() => {
    const socket = socketRef.current;
    setReaction(null);
    if (!socket || !joinVersion) return undefined;
    const receive = ({ meetingId: id, reaction: next }, ai) => {
      if (id !== meetingId || !next || !Object.hasOwn(REACTIONS, next.icon)
        || (ai && !aiEnabled) || lastAccepted.current === next.id) return;
      lastAccepted.current = next.id;
      setReaction({ ...next, ai, receivedAt: Date.now() });
    };
    const person = (payload) => receive(payload, false);
    const assistant = (payload) => receive(payload, true);
    socket.on("pilot:reaction", person);
    socket.on("live:reaction", assistant);
    return () => {
      socket.off("pilot:reaction", person);
      socket.off("live:reaction", assistant);
    };
  }, [socketRef, meetingId, joinVersion, aiEnabled]);
  return reaction;
}

export function ReactionPicker({ socketRef, meetingId }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const close = useRef(null);
  const toggle = useRef(null);
  const last = useRef(0);
  const react = (icon) => {
    const socket = socketRef.current;
    if (!socket?.connected || Date.now() - last.current < 2500) {
      setStatus(t("Wait a moment before reacting."));
      return;
    }
    last.current = Date.now();
    setStatus("");
    setOpen(false);
    toggle.current?.focus();
    socket.timeout(4000).emit("pilot:reaction", { meeting_id: meetingId, icon }, (error, reply) => {
      if (error || reply?.type !== "OK") setStatus(t("Could not send this reaction."));
    });
  };
  useEffect(() => {
    if (open) close.current?.querySelector("button")?.focus();
  }, [open]);
  return <div className="room-reaction-picker" onKeyDown={(event) => {
    if (event.key === "Escape" && open) {
      setOpen(false);
      toggle.current?.focus();
    }
  }}>
    <button ref={toggle} type="button" className={`ctrl-circle${open ? " is-active" : ""}`}
      aria-label={t("Reactions")} title={t("Reactions")} aria-expanded={open} onClick={() => setOpen(!open)}>
      <SmilePlus size={18} />
    </button>
    {open && <div ref={close} className="room-reaction-options" role="group" aria-label={t("Send a reaction")}>
      {Object.entries(REACTIONS).map(([icon, [emoji, label]]) => <button type="button" key={icon}
        title={t(label)} aria-label={t(label)} onClick={() => react(icon)}>{emoji}</button>)}
    </div>}
    {status && <span className="sr-only" role="status">{status}</span>}
  </div>;
}

export default function RoomPresentation({
  presentation, cards, reaction, anchor, reducedMotion, onView, onSaved, nameFor,
}) {
  const t = useT();
  const [closed, setClosed] = useState(null);
  const [now, setNow] = useState(Date.now);
  const panel = useRef(null);
  const liveCards = presentation?.cardIds.map((id) => cards[id]).filter(Boolean) || [];
  const first = liveCards[0];
  const activeNotice = first && closed !== presentation.id && now < presentation.at + PRESENTATION_MS;
  const activeReaction = reaction && now < reaction.receivedAt + REACTION_MS;
  const event = activeNotice ? presentation : activeReaction ? reaction : null;
  const activeKey = event?.id;
  useLayoutEffect(() => {
    if (!panel.current || !anchor.current || !activeKey || reducedMotion || !activeNotice) return;
    const target = panel.current.getBoundingClientRect();
    const source = anchor.current.getBoundingClientRect();
    panel.current.style.setProperty("--from-x", (source.left - target.left) + "px");
    panel.current.style.setProperty("--from-y", (source.top - target.top) + "px");
    panel.current.dataset.travel = "true";
  }, [activeKey, activeNotice, anchor, reducedMotion]);
  useEffect(() => {
    setNow(Date.now());
    const deadlines = [presentation?.at + PRESENTATION_MS, reaction?.receivedAt + REACTION_MS]
      .filter((end) => Number.isFinite(end) && end > Date.now());
    const timers = deadlines.map((end) => window.setTimeout(() => setNow(Date.now()), end - Date.now() + 10));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [presentation, reaction]);
  if (!event) return null;
  if (!activeNotice) {
    const [emoji, label] = REACTIONS[reaction.icon];
    return <div className="room-pop room-pop-reaction" data-motion={reducedMotion ? "reduce" : undefined} key={activeKey} role="status">
      <span aria-label={t(label)} role="img">{emoji}</span>
      <strong>{reaction.ai ? t("Assistant") : nameFor(reaction.author)}</strong>
    </div>;
  }
  const approved = presentation.kind === "approved";
  const proposal = first.proposal || {};
  const isEvent = proposal.operation?.endsWith("_event");
  const needsDetails = liveCards.some(({ proposal: p, needsRecheck }) => p?.status === "needs_clarification" || needsRecheck);
  const when = isEvent ? proposal.start : proposal.deadline;
  const owner = proposal.owner?.replace(/\s*<[^>]+>/u, "").trim();
  const Icon = approved ? Check : isEvent ? Calendar : ListTodo;
  return <section ref={panel} key={activeKey} className="room-pop" data-tone={approved ? "approved" : needsDetails ? "attention" : isEvent ? "calendar" : "task"}
    data-motion={reducedMotion ? "reduce" : undefined}>
    <div className="room-pop-icon"><Icon size={19} /></div>
    <div className="room-pop-body">
      <div role="status">
        <small>{approved ? t("Proposal saved") : needsDetails ? t("Needs confirmation")
          : liveCards.length > 1 ? t("{count} new proposals", { count: liveCards.length }) : t("New proposal")}</small>
        <strong>{proposal.title}</strong>
        <span>{[owner, when && formatDateTime(when)].filter(Boolean).join(" · ")}</span>
      </div>
      {approved && first.appliedItemId ? <button type="button" onClick={() => {
        setClosed(activeKey);
        onSaved(first);
      }}>{t(isEvent ? "Open calendar item" : "Open saved task")}</button> : <button type="button" onClick={() => {
        setClosed(activeKey);
        onView(first.id);
      }}><Sparkles size={13} />{t("Review proposal")}</button>}
    </div>
    <button className="room-pop-close" type="button" aria-label={t("Dismiss notification")} onClick={() => setClosed(activeKey)}>
      <X size={14} />
    </button>
  </section>;
}
