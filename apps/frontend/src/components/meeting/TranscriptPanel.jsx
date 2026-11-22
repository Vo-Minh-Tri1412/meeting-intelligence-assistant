import { useEffect, useLayoutEffect, useRef, useState } from "react";
import gsap from "gsap";
import { Activity, Play, Square } from "lucide-react";
import { friendlyAudioError } from "./audioErrors.js";
import "./TranscriptPanel.css";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

const PHASE_LABEL = {
  IDLE: "Off",
  DISABLED: "Live ASR is off on the server",
  STARTING: "Starting…",
  RUNNING: "Transcribing",
  RECONNECTING: "Reconnecting…",
  STOPPING: "Stopping…",
  STOPPED: "Stopped",
  FAILED: "Error",
};

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
const triple = (x) => (x ? `${x.p50} / ${x.p95} / ${x.max}` : "–");

/** Live ASR numbers for the participant who runs ASR (sent by the server every 2 s). */
export function AudioStats({ stats, restarts = 0 }) {
  const t = useT();
  if (!stats) return null;
  const rows = [
    ["ASR server ACK (ms, p50/p95/max)", triple(stats.ack_ms)],
    ["Text appears after speech (ms)", triple(stats.lag_ms)],
    ["Text finalized after speech (ms)", triple(stats.final_lag_ms)],
    ["Buffered audio (100 ms frames)", t("{used} / {total} (max {max})", { used: stats.buffered + stats.in_flight, total: stats.buffer_frames, max: stats.max_buffered })],
    ["Frames waiting in the browser", String(stats.browser_pending ?? 0)],
    ["Sent", i18nT("{frames} frames · {seconds}s", { frames: stats.frames, seconds: stats.uptime_s })],
    ["Reconnects", String(Math.max(restarts, stats.resumes ?? 0))],
    ["Late UI acknowledgements", String(stats.ui_ack_late)],
  ];
  return (
    <dl className="mt-asr-stats" aria-label={t("Live ASR metrics")}>
      {rows.map(([label, value]) => (
        <div key={label}><dt>{i18nT(label)}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

/** Live ASR transcript: start/stop controls and rows (data-segment-id is used for jumps). */
export default function TranscriptPanel({ liveAudio, audioAvailable, subtitles = false }) {
  const t = useT();
  const listRef = useRef(null);
  const stickToBottom = useRef(true);
  const animatedSegments = useRef(new Set());
  const [showStats, setShowStats] = useState(false);

  const onScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
    if (!el) return;
    const newRows = liveAudio.rows
      .filter((segment) => !animatedSegments.current.has(segment.segment_id))
      .map((segment) => el.querySelector(`[data-segment-id="${CSS.escape(segment.segment_id)}"]`))
      .filter(Boolean);
    if (!newRows.length) return;
    newRows.forEach((row) => animatedSegments.current.add(row.dataset.segmentId));
    gsap.fromTo(newRows, { opacity: 0, x: -10 }, {
      opacity: 1, x: 0, duration: 0.3, stagger: 0.025, ease: "power2.out",
      clearProps: "transform",
    });
  }, [liveAudio.rows]);

  useEffect(() => { stickToBottom.current = true; }, [subtitles]);

  const { phase, error } = liveAudio;
  const stoppable = phase === "RUNNING" || phase === "RECONNECTING";
  const message = phase === "RECONNECTING"
    ? `${friendlyAudioError(error)} ${t("Retrying (attempt {n})…", { n: liveAudio.attempt })}`
    : friendlyAudioError(error);
  return (
    <div className={`mt-transcript ${subtitles ? "mt-transcript--subtitles" : ""}`}>
      <div className="mt-transcript-bar">
        <span className={`mt-asr-phase mt-asr-phase--${String(phase).toLowerCase()}`} role="status">
          <i /> {i18nT(PHASE_LABEL[phase] || phase)}
        </span>
        {liveAudio.stats && (
          <button type="button" className="mt-asr-stats-toggle" aria-pressed={showStats}
            onClick={() => setShowStats((v) => !v)} title={t("ASR speed metrics")}>
            <Activity size={12} />
          </button>
        )}
        {stoppable ? (
          <button type="button" onClick={liveAudio.stop}><Square size={12} /> {t("Stop ASR")}</button>
        ) : (
          <button type="button" disabled={!audioAvailable || !["IDLE", "STOPPED", "FAILED"].includes(phase)}
            onClick={liveAudio.start} title={audioAvailable ? i18nT("Start live transcription") : i18nT("Turn on your microphone first")}>
            <Play size={12} /> {phase === "FAILED" ? i18nT("Retry ASR") : i18nT("Start ASR")}
          </button>
        )}
      </div>
      {message && (
        <p className={`mt-transcript-error ${phase === "RECONNECTING" ? "is-retrying" : ""}`} role="alert" title={error}>
          {message}
        </p>
      )}
      {showStats && <AudioStats stats={liveAudio.stats} restarts={liveAudio.restarts} />}
      <div ref={listRef} className="meeting-transcript-rows" aria-live="polite" onScroll={onScroll}>
        {liveAudio.rows.map((segment) => {
          const units = splitText(segment.text);
          return (
          <div key={`${segment.meeting_id}:${segment.segment_id}`} data-segment-id={segment.segment_id}
            className={segment.is_final ? "" : "is-provisional"}>
            <p><time>{seconds(segment.start_ms)}{segment.end_ms != null ? ` – ${seconds(segment.end_ms)}` : ''}</time>
              <span><b>{segment.speaker_id || 'UNKNOWN / UNVERIFIED'}:</b> {units.length <= 1 ? segment.text : ''}</span>
            </p>
            {units.length > 1 && <>
              {units.map(unit=><div className="whitespace-pre-wrap" key={unit.firstWord}>{unit.text}</div>)}
              <details><summary>Original transcript segment</summary><p>{segment.text}</p></details>
            </>}
          </div>
          );
        })}
        {!liveAudio.rows.length && (
          <p className="mt-transcript-empty">
            {audioAvailable ? i18nT("Press “Start ASR” to start transcribing the meeting.") : i18nT("Turn on your microphone to transcribe.")}
          </p>
        )}
      </div>
    </div>
  );
}
import {splitText} from './splitSubtitleText.mjs';
