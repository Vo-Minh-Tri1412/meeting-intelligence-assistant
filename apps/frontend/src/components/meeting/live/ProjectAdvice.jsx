import { formatClock, formatDateTime } from "../../../lib/format";
import { useT } from "../../../i18n/I18nProvider";
import MeetingVisual from "./MeetingVisual.jsx";
import { projectDocumentUrl } from "../../../service/projectsApi";

export default function ProjectAdvice({ advice, enabled, onOpenResource }) {
  const t = useT();

  return (
    <div className="meeting-insight project-advice" aria-live="polite">
      {!enabled && <p>{t("The assistant isn’t available in this room.")}</p>}
      {enabled && !advice && <p>{t("Say “Trợ lý ơi” or “AI ơi”, ask your question, then pause briefly.")}</p>}
      {advice && <>
      {Number.isFinite(advice.spokenMs)
        ? <small>{t(advice.approximate ? "Spoken around {time}" : "Spoken at {time}", { time: formatClock(advice.spokenMs / 1000) })}</small>
        : advice.receivedAt && <small>{t("Processed at {time}", { time: formatDateTime(advice.receivedAt) })}</small>}
      {advice.status === "processing" && <p role="status">{t("One moment…")}</p>}
      {advice.status === "needs_request" && <p>{t("I’m here. How can I help?")}</p>}
      {["failed", "interrupted"].includes(advice.status) && <p>{t("I couldn’t answer just now. Could you try again?")}</p>}
      {advice.answer && <p>{advice.answer}</p>}
      {advice.view && onOpenResource && <button type="button" className="live-btn" onClick={() => onOpenResource(advice.view)}>
        {t(advice.view === "calendar" ? "Project calendar" : "Project documents")}
      </button>}
      {advice.visual && <MeetingVisual visual={advice.visual} />}
      {!advice.visual && advice.diagram && <figure className="meeting-flow"><figcaption>{advice.diagram.title}</figcaption>
        <ol>{advice.diagram.steps.map((step, index) => <li key={index}>{step}</li>)}</ol></figure>}
      {advice.directions?.map((direction, index) => (
        <section key={`${direction.title}-${index}`}>
          <h3>{direction.title}</h3>
          <p>{direction.rationale}</p>
          <p><strong>{t("First step")}</strong> {direction.first_step}</p>
        </section>
      ))}
      {Boolean(advice.citations?.length) && (
        <section>
          <h3>{t("Document sources")}</h3>
          <ul className="project-advice-sources">
            {advice.citations.map(({ id, projectId, documentId, name, kind, start, end }) => {
              const location = kind === "page" ? t("Page {start}", { start })
                : kind === "paragraph"
                  ? (start === end ? t("Paragraph {start}", { start }) : t("Paragraphs {start}–{end}", { start, end }))
                  : (start === end ? t("Line {start}", { start }) : t("Lines {start}–{end}", { start, end }));
              return <li key={id}><a href={projectDocumentUrl(projectId, documentId)} onClick={onOpenResource ? (event) => {
                  event.preventDefault();
                  onOpenResource("documents", { id: documentId, name, start });
                } : undefined}>{name} · {location}</a></li>;
            })}
          </ul>
        </section>
      )}
      {advice.question && <details className="project-advice-question">
        <summary>{t("Question heard")}</summary><p>{advice.question}</p>
      </details>}
      </>}
    </div>
  );
}
