import { useState } from "react";
import { useT } from "../../../i18n/I18nProvider";

/**
 * Host-only technical view of the multi-track capture (what the QA screen shows inline):
 * per-track recording state, clock synchronisation, gaps, S01/ASR job state and clock evidence import.
 * The full QA screen stays available at /meet/:id?qa=1 for the ASR team.
 */
export default function CallDiagnostics({ status, origin, meetingId, onRefresh }) {
  const t = useT();
  const [message, setMessage] = useState("");
  if (!status) return <p className="call-empty">{t("No data yet.")}</p>;
  const capacity = status.storage_capacity;
  const phase = {
    OPEN: t("In progress"), FINALIZING: t("Saving your audio…"), FINALIZED: t("Meeting ended"),
  }[status.phase];
  const job = {
    NOT_STARTED: t("Not started"), QUEUED: t("Queued"), RUNNING: t("Processing"),
    COMPLETE: t("Complete"), FAILED: t("Failed"),
  }[status.job?.status];

  const importEvidence = async (event) => {
    setMessage("");
    try {
      const file = event.target.files?.[0];
      if (!file) return;
      if (file.size > 32768) throw new Error("Clock evidence exceeds 32 KiB");
      const evidence = JSON.parse(await file.text());
      const res = await fetch(`${origin}/pilot/${meetingId}/synchronization`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(evidence),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Synchronization import failed");
      setMessage(t("Clock evidence imported."));
      onRefresh?.();
    } catch (e) {
      setMessage(e.message);
    }
  };

  return (
    <div className="call-diag">
      <dl>
        <dt>{t("Meeting phase")}</dt><dd>{phase || status.phase}</dd>
        <dt>{t("ASR job")}</dt><dd>{job || status.job?.status || "—"}</dd>
        <dt>{t("Microphones")}</dt><dd>{status.active_microphones} / {status.mic_capacity}</dd>
        {status.streaming_startup?.status && <><dt>S01</dt><dd>{status.streaming_startup.status}</dd></>}
        {capacity && <>
          <dt>{t("Storage")}</dt>
          <dd>{capacity.level === "EXHAUSTED"
            ? t("Recording storage is full.")
            : capacity.remaining_seconds == null
              ? t("{size} MiB available for recording", { size: Math.floor(capacity.source_remaining_bytes / 1048576) })
              : t("{minutes} min left at the current microphone rate", { minutes: Math.floor(capacity.remaining_seconds / 60) })}</dd>
        </>}
      </dl>
      {status.job?.error && <p className="chat-error">{status.job.error}</p>}
      {status.streaming_startup?.error && <p className="chat-error">{status.streaming_startup.error}</p>}

      <h4>{t("Tracks")}</h4>
      {!(status.tracks || []).length && <p className="call-empty">{t("No recordings yet.")}</p>}
      <table className="call-diag-table">
        <thead>
          <tr><th>{t("Participant")}</th><th>{t("Epoch")}</th><th>{t("State")}</th><th>{t("Chunks")}</th><th>{t("Samples")}</th><th>{t("Clock")}</th></tr>
        </thead>
        <tbody>
          {(status.tracks || []).map((tr) => (
            <tr key={tr.track_id} title={tr.track_id}>
              <td>{tr.participant_id}</td>
              <td>{tr.recording_epoch}</td>
              <td>{tr.failure || tr.status}</td>
              <td>{tr.saved_chunks}</td>
              <td>{tr.sample_count}</td>
              <td>{tr.sync_status}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(status.tracks || []).flatMap((tr) => (tr.gaps || []).map((g) => (
        <p key={`${tr.track_id}-${g.start}`} className="call-diag-gap">
          {tr.participant_id} · {g.status} · [{g.start}, {g.end ?? "?"})
        </p>
      )))}

      {status.is_host && status.phase === "OPEN" && (
        <details>
          <summary>{t("Import verified clock evidence")}</summary>
          <input type="file" accept="application/json,.json" onChange={importEvidence} />
        </details>
      )}
      {message && <p className="call-empty">{message}</p>}
      <p className="call-empty">{t("Full QA view for the ASR team: open this meeting with ?qa=1 after leaving the call.")}</p>
    </div>
  );
}
