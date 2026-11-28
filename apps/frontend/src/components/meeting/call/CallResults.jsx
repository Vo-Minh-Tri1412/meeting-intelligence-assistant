import { useCallback, useEffect, useMemo, useState } from "react";
import { Calendar, CheckCircle2, ListTodo, Loader2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useT } from "../../../i18n/I18nProvider";
import { formatDateTime } from "../../../lib/format";
import { actionsError, applyProposal } from "../../../service/actionsApi";
import { decideLiveProposal, getMeetingOutcome, liveError } from "../../../service/liveApi";
import LiveProposalCard from "../live/LiveProposalCard.jsx";
import { applyPayloadFromCard, isLiveApprovalConflict } from "../live/liveState.js";
import { outcomeSections, withoutDecided } from "./outcomeModel.mjs";

/**
 * After the meeting: what it produced — the AI summary, the tasks / events approved from it and
 * the AI proposals the host can still approve. The transcript and recordings are not shown.
 */
export default function CallResults({ meetingId, title }) {
  const t = useT();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(() => getMeetingOutcome(meetingId)
    .then((data) => { setOutcome(data); setError(""); })
    .catch((err) => setError(liveError(err))), [meetingId]);
  useEffect(() => { void load(); }, [load]);

  const reviewPending = outcome?.summary?.reviewStatus === "pending";
  useEffect(() => {
    if (!reviewPending) return undefined;
    let active = true;
    let timer;
    const refreshSummary = async () => {
      try {
        const { summary } = await getMeetingOutcome(meetingId);
        if (!active) return;
        setOutcome((current) => current && { ...current, summary });
        if (summary.reviewStatus !== "pending") return;
      } catch { /* Retry on the next poll. */ }
      if (active) timer = window.setTimeout(refreshSummary, 3000);
    };
    timer = window.setTimeout(refreshSummary, 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [meetingId, reviewPending]);

  const actions = useMemo(() => {
    const decide = async (id, status) => {
      try {
        await decideLiveProposal(meetingId, id, status);
      } catch (err) {
        return { ok: false, message: liveError(err) };
      }
      setOutcome((current) => current && { ...current, pending: withoutDecided(current.pending, id, status) });
      if (status === "applied") void load();
      return { ok: true };
    };
    return {
      sync: load,
      markApplied: (id) => decide(id, "applied"),
      dismiss: (id) => decide(id, "dismissed"),
      restore: (id) => decide(id, "pending"),
      quickApply: async (card, { allowOverlap = false } = {}) => {
        try {
          await applyProposal(applyPayloadFromCard(card, meetingId, { allowOverlap }));
        } catch (err) {
          const data = err?.response?.data;
          if (err?.response?.status === 409 && data?.code === "EVENT_OVERLAP") {
            return { ok: false, conflicts: data.conflicts || [], message: data.msg };
          }
          if (isLiveApprovalConflict(err)) void load();
          return { ok: false, message: actionsError(err) };
        }
        return decide(card.id, "applied");
      },
    };
  }, [meetingId, load]);

  const back = (
    <button type="button" className="lobby-back-btn" onClick={() => navigate("/workspace?view=meetings")}>
      {t("Back to workspace")}
    </button>
  );

  if (!outcome) {
    return (
      <div className="meeting-lobby-card call-results">
        <h2>{title || t("Meeting")}</h2>
        {error ? <p className="chat-error" role="alert">{error}</p> : <Loader2 className="call-spin" />}
        <div className="call-results-actions">{back}</div>
      </div>
    );
  }

  const shown = outcomeSections(outcome);
  const { summary } = outcome;
  return (
    <div className="meeting-lobby-card call-results">
      <h2>{outcome.title || title || t("Meeting")}</h2>
      <p className="call-results-state is-ready"><CheckCircle2 size={18} /> {t("This meeting has ended.")}</p>

      <section className="call-results-section" aria-label={t("Meeting summary")}>
        <h3>{t("Meeting summary")}</h3>
        {reviewPending && <p className="call-results-empty" role="status">
          {summary.reviewStage === "preparing"
            ? t("Preparing the full meeting summary…")
            : t("Reviewing decisions and tasks from the whole meeting…")}
        </p>}
        {summary.reviewStatus === "completed" && <p className="call-results-state is-ready" role="status">{t("The full meeting summary is ready.")}</p>}
        {["failed", "unavailable"].includes(summary.reviewStatus) && (
          <p className="call-results-empty" role="status">{t("Final transcript review unavailable.")}</p>
        )}
        {!shown.summary && !reviewPending && <p className="call-results-empty">{t("No summary was produced for this meeting.")}</p>}
        {summary.topics.map((topic, index) => (
          <div key={`${topic.title}-${index}`} className="call-results-topic">
            {topic.title && <strong>{topic.title}</strong>}
            <p>{topic.summary}</p>
          </div>
        ))}
        {summary.text && <p>{summary.text}</p>}
        {summary.agendaDone.length > 0 && (
          <p className="call-results-agenda">
            <CheckCircle2 size={14} /> {t("Agenda covered:")} {summary.agendaDone.join(", ")}
          </p>
        )}
        {summary.partial && <p className="call-results-empty">{t("This summary may be incomplete.")}</p>}
      </section>

      <section className="call-results-section" aria-label={t("Tasks and events from this meeting")}>
        <h3>{t("Tasks and events from this meeting")}</h3>
        {!shown.items && <p className="call-results-empty">{t("No tasks or events were approved in this meeting.")}</p>}
        <ul className="call-results-items">
          {outcome.tasks.map((task) => (
            <li key={task.id} className={task.status === "completed" ? "is-done" : ""}>
              <ListTodo size={15} />
              <span>
                <strong>{task.title}</strong>
                <small>
                  {[task.owner, task.deadline && t("Due {date}", { date: formatDateTime(task.deadline) }),
                    task.status === "completed" && t("Done")].filter(Boolean).join(" · ")}
                </small>
              </span>
            </li>
          ))}
          {outcome.events.map((event) => (
            <li key={event.id}>
              <Calendar size={15} />
              <span>
                <strong>{event.title}</strong>
                <small>{[formatDateTime(event.start), event.location].filter(Boolean).join(" · ")}</small>
              </span>
            </li>
          ))}
        </ul>
      </section>

      {shown.pending && (
        <section className="call-results-section" aria-label={t("AI proposals waiting for approval")}>
          <h3>{t("AI proposals waiting for approval")}</h3>
          <div className="call-results-pending">
            {outcome.pending.map((card) => (
              <LiveProposalCard key={card.id} card={card} meetingId={meetingId} isHost={outcome.isHost} actions={actions} />
            ))}
          </div>
        </section>
      )}

      {error && <p className="chat-error" role="alert">{error}</p>}
      <div className="call-results-actions">
        {outcome.tasks.length > 0 && (
          <button type="button" className="lobby-join-btn" onClick={() => navigate("/workspace?view=tasks")}>
            {t("Go to tasks")}
          </button>
        )}
        {outcome.events.length > 0 && (
          <button type="button" className="lobby-join-btn" onClick={() => navigate("/workspace?view=schedule")}>
            {t("Go to schedule")}
          </button>
        )}
        {back}
      </div>
    </div>
  );
}
