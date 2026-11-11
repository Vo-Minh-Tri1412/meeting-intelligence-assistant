import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, Play, Square } from "lucide-react";
import { friendlyAudioError } from "./audioErrors.js";
import "./TranscriptPanel.css";

const PHASE_LABEL = {
  IDLE: "Chưa bật",
  DISABLED: "ASR trực tiếp đang tắt trên máy chủ",
  STARTING: "Đang khởi động…",
  RUNNING: "Đang chép lời",
  RECONNECTING: "Đang kết nối lại…",
  STOPPING: "Đang dừng…",
  STOPPED: "Đã dừng",
  FAILED: "Lỗi",
};

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
const triple = (x) => (x ? `${x.p50} / ${x.p95} / ${x.max}` : "–");

/** Live ASR numbers for the participant who runs ASR (sent by the server every 2 s). */
export function AudioStats({ stats, restarts = 0 }) {
  if (!stats) return null;
  const rows = [
    ["Máy chủ ASR xác nhận (ms, p50/p95/max)", triple(stats.ack_ms)],
    ["Chữ xuất hiện sau lời nói (ms)", triple(stats.lag_ms)],
    ["Chữ chốt sau lời nói (ms)", triple(stats.final_lag_ms)],
    ["Âm thanh đang đệm (khung 100 ms)", `${stats.buffered + stats.in_flight} / ${stats.buffer_frames} (cao nhất ${stats.max_buffered})`],
    ["Khung chờ ở trình duyệt", String(stats.browser_pending ?? 0)],
    ["Đã gửi", `${stats.frames} khung · ${stats.uptime_s}s`],
    ["Kết nối lại", String(Math.max(restarts, stats.resumes ?? 0))],
    ["Giao diện xác nhận trễ", String(stats.ui_ack_late)],
  ];
  return (
    <dl className="mt-asr-stats" aria-label="Số đo ASR trực tiếp">
      {rows.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

/** Live ASR transcript: start/stop controls and rows (data-segment-id is used for jumps). */
export default function TranscriptPanel({ liveAudio, audioAvailable, subtitles = false }) {
  const listRef = useRef(null);
  const stickToBottom = useRef(true);
  const [showStats, setShowStats] = useState(false);

  const onScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [liveAudio.rows]);

  useEffect(() => { stickToBottom.current = true; }, [subtitles]);

  const { phase, error } = liveAudio;
  const stoppable = phase === "RUNNING" || phase === "RECONNECTING";
  const message = phase === "RECONNECTING"
    ? `${friendlyAudioError(error)} Đang thử lại (lần ${liveAudio.attempt})…`
    : friendlyAudioError(error);
  return (
    <div className={`mt-transcript ${subtitles ? "mt-transcript--subtitles" : ""}`}>
      <div className="mt-transcript-bar">
        <span className={`mt-asr-phase mt-asr-phase--${String(phase).toLowerCase()}`} role="status">
          <i /> {PHASE_LABEL[phase] || phase}
        </span>
        {liveAudio.stats && (
          <button type="button" className="mt-asr-stats-toggle" aria-pressed={showStats}
            onClick={() => setShowStats((v) => !v)} title="Số đo tốc độ ASR">
            <Activity size={12} />
          </button>
        )}
        {stoppable ? (
          <button type="button" onClick={liveAudio.stop}><Square size={12} /> Dừng ASR</button>
        ) : (
          <button type="button" disabled={!audioAvailable || !["IDLE", "STOPPED", "FAILED"].includes(phase)}
            onClick={liveAudio.start} title={audioAvailable ? "Bắt đầu chép lời trực tiếp" : "Bật micro trước"}>
            <Play size={12} /> {phase === "FAILED" ? "Thử lại ASR" : "Start ASR"}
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
        {liveAudio.rows.map((segment) => (
          <p key={`${segment.meeting_id}:${segment.segment_id}`} data-segment-id={segment.segment_id}
            className={segment.is_final ? "" : "is-provisional"}>
            <time>{seconds(segment.start_ms)}</time>
            <span><b>{segment.speaker_id || "Người nói"}:</b> {segment.text}</span>
          </p>
        ))}
        {!liveAudio.rows.length && (
          <p className="mt-transcript-empty">
            {audioAvailable ? "Bấm “Start ASR” để bắt đầu chép lời cuộc họp." : "Bật micro để có thể chép lời."}
          </p>
        )}
      </div>
    </div>
  );
}
