import { useT } from "../../../i18n/I18nProvider";

function timestamp(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function MeetingRecap({ recap, onSeekSegment }) {
  const t = useT();
  if (!recap) return <p className="live-empty" role="status">{t("Preparing the meeting summary…")}</p>;

  return (
    <div className="meeting-insight meeting-recap">
      <p className="meeting-insight-meta">
        {t(recap.approximateTime ? "Updated through about {time}" : "Updated through {time}", {
          time: timestamp(recap.coveredThroughMs),
        })}
      </p>
      {recap.partial && <p className="meeting-insight-meta">{t("Some parts of the transcript are missing.")}</p>}
      {!recap.topics.length && <p>{t("There is no discussion to summarize yet.")}</p>}
      {recap.topics.map((topic, index) => (
        <section key={`${topic.title}-${index}`}>
          <h3>{topic.title}</h3>
          <p>{topic.summary}</p>
          <div className="meeting-recap-sources">
            {topic.sources.map(({ id, startMs }) => (
              <button key={id} type="button" onClick={() => onSeekSegment(id)}
                aria-label={t("Open transcript at {time}", { time: timestamp(startMs) })}>
                {timestamp(startMs)}
              </button>
            ))}
          </div>
        </section>
      ))}
      {recap.currentTopic && <section><h3>{t("Being discussed now")}</h3><p>{recap.currentTopic}</p></section>}
    </div>
  );
}
