import { useT } from "../../../i18n/I18nProvider";

export default function ProjectAdvice({ advice }) {
  const t = useT();
  const hint = t("Say “Trợ lý ơi” followed by your project question.");
  if (!advice) return <p className="live-empty">{hint}</p>;

  return (
    <div className="meeting-insight project-advice" aria-live="polite">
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
    </div>
  );
}
