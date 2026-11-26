import { useT } from "../../../i18n/I18nProvider";
import { projectDocumentUrl } from "../../../service/projectsApi";

export default function ProjectAdvice({ advice, enabled }) {
  const t = useT();

  return (
    <div className="meeting-insight project-advice" aria-live="polite">
      {!enabled && <p>{t("The meeting assistant is disabled on this server.")}</p>}
      {enabled && <p>{t("Say “Trợ lý ơi” or “AI ơi”, ask your question, then pause briefly.")}</p>}
      {advice && <>
      {advice.question && <section><h3>{t("Question heard")}</h3><p>{advice.question}</p></section>}
      {advice.status === "processing" && <p>{t("Analyzing the question…")}</p>}
      {advice.status === "needs_request" && <p>{t("What would you like me to analyze or suggest?")}</p>}
      {["failed", "interrupted"].includes(advice.status) && <p>{t("Project advice is unavailable. Try asking again.")}</p>}
      {advice.answer && <p>{advice.answer}</p>}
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
              return <li key={id}><a href={projectDocumentUrl(projectId, documentId)}>{name} · {location}</a></li>;
            })}
          </ul>
        </section>
      )}
      </>}
    </div>
  );
}
