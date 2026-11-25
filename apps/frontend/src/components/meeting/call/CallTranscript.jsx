import { useEffect, useRef } from "react";
import { useT } from "../../../i18n/I18nProvider";
import { transcriptRows } from "./callModel.mjs";

/** Live (S01) transcript: everyone in the call sees it; updates every couple of seconds. */
export default function CallTranscript({ segments, directory, subtitles = false, blockedReason = "", showReason = false, recordingFailed = false }) {
  const t = useT();
  const listRef = useRef(null);
  const rows = transcriptRows(segments, directory);
  const stickRef = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, rows.at(-1)?.text]);

  const blocked = blockedReason && (
    <p className="call-asr-blocked" role="status" title={blockedReason}>
      {recordingFailed
        ? t("Live transcription is not available right now.")
        : t("Live transcription is not available on this server right now. Your audio is still recorded.")}
      {showReason && <><br /><small>{blockedReason}</small></>}
    </p>
  );
  if (!rows.length) {
    if (blocked) return blocked;
    return <p className="call-empty">{t("Turn on your microphone and speak — the transcript appears here.")}</p>;
  }
  return (
    <div
      ref={listRef}
      className={`meeting-transcript-rows call-transcript ${subtitles ? "is-subtitles" : ""}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {rows.map((row) => (
        <p key={row.id} data-segment-id={row.segmentId} className={row.final ? "" : "is-partial"}>
          <strong>{row.speaker}</strong>
          <span>{row.text}</span>
        </p>
      ))}
    </div>
  );
}
