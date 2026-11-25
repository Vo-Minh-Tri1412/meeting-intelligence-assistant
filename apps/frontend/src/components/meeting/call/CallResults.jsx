import { useEffect, useState } from "react";
import { CheckCircle2, Download, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useT } from "../../../i18n/I18nProvider";
import PilotSubtitles from "../PilotSubtitles.jsx";
import { nameFor, processingState } from "./callModel.mjs";

/**
 * After the meeting: the host / moderators follow the post-meeting processing (S02) and get the
 * per-person transcripts and the results ZIP; everyone else just sees that the meeting ended.
 */
export default function CallResults({ meetingId, origin, title, directory, initialStatus }) {
  const t = useT();
  const navigate = useNavigate();
  const [status, setStatus] = useState(initialStatus);
  const [transcripts, setTranscripts] = useState(null);
  const [error, setError] = useState("");
  const state = processingState(status);

  useEffect(() => {
    if (!status?.operator || state === "ready" || state === "failed") return undefined;
    const timer = window.setInterval(async () => {
      const res = await fetch(`${origin}/pilot/${meetingId}/status`, { credentials: "include" }).catch(() => null);
      if (res?.ok) setStatus(await res.json());
    }, 3000);
    return () => window.clearInterval(timer);
  }, [status?.operator, state, origin, meetingId]);

  useEffect(() => {
    if (!status?.operator || !status.export_available) return;
    fetch(`${origin}/pilot/${meetingId}/transcripts`, { credentials: "include" })
      .then(async (res) => { if (res.ok) setTranscripts(await res.json()); })
      .catch(() => {});
  }, [status?.operator, status?.export_available, status?.job?.status, origin, meetingId]);

  const retry = async () => {
    setError("");
    const res = await fetch(`${origin}/pilot/${meetingId}/batch/retry`, { method: "POST", credentials: "include" });
    if (!res.ok) setError(t("Retry is not available right now."));
    else setStatus((s) => ({ ...s, job: { ...s.job, status: "QUEUED" } }));
  };

  const back = (
    <button type="button" className="lobby-back-btn" onClick={() => navigate("/workspace?view=meetings")}>
      {t("Back to workspace")}
    </button>
  );

  if (!status?.operator) {
    return (
      <div className="meeting-lobby-card call-results">
        <h2>{title || t("Meeting")}</h2>
        <p>{t("This meeting has ended.")}</p>
        {back}
      </div>
    );
  }

  return (
    <div className="meeting-lobby-card call-results">
      <h2>{title || t("Meeting")}</h2>
      <div className={`call-results-state is-${state}`}>
        {state === "ready" && <><CheckCircle2 size={18} /> {t("Transcripts are ready.")}</>}
        {(state === "processing" || state === "saving") && <><Loader2 size={18} className="call-spin" /> {t("Processing the recordings… you will get a notification when it is done.")}</>}
        {state === "failed" && <><TriangleAlert size={18} /> {t("Processing stopped: {status}", { status: status.job?.status })}</>}
      </div>
      <div className="call-results-actions">
        {status.export_available && (
          <a className="lobby-join-btn" href={`${origin}/pilot/${meetingId}/export.zip`}>
            <Download size={15} /> {t("Download results (.zip)")}
          </a>
        )}
        {status.is_host && ["BLOCKED_RESTART", "BLOCKED_CAPACITY"].includes(status.job?.status) && (
          <button type="button" className="lobby-back-btn" onClick={retry}><RotateCcw size={15} /> {t("Retry")}</button>
        )}
        {back}
      </div>
      {error && <p className="chat-error">{error}</p>}
      {transcripts?.individual?.length > 0 && (
        <section className="call-results-transcripts">
          <h3>{t("Transcript per person")}</h3>
          {transcripts.individual.map((doc) => (
            <details key={doc.track_id}>
              <summary>{nameFor(doc.participant_id, directory)} · {doc.status}</summary>
              {doc.audio_source && doc.playback_allowed && (
                <audio controls preload="none" src={`${origin}/pilot/${meetingId}/audio/${doc.track_id}`} />
              )}
              <PilotSubtitles track={doc} />
            </details>
          ))}
        </section>
      )}
    </div>
  );
}
