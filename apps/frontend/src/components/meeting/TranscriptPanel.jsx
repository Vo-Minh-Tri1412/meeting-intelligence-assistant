import { useEffect, useLayoutEffect, useRef } from "react";
import { Play, Square } from "lucide-react";
import "./TranscriptPanel.css";

const PHASE_LABEL = {
  IDLE: "Chưa bật",
  DISABLED: "ASR trực tiếp đang tắt trên máy chủ",
  STARTING: "Đang khởi động…",
  RUNNING: "Đang chép lời",
  STOPPING: "Đang dừng…",
  STOPPED: "Đã dừng",
  FAILED: "Lỗi",
};

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** Live ASR transcript: start/stop controls and rows (data-segment-id is used for jumps). */
export default function TranscriptPanel({ liveAudio, audioAvailable, subtitles = false }) {
  const listRef = useRef(null);
  const stickToBottom = useRef(true);

  const onScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [liveAudio.rows]);

  useEffect(() => { stickToBottom.current = true; }, [subtitles]);

  const running = liveAudio.phase === "RUNNING";
  return (
    <div className={`mt-transcript ${subtitles ? "mt-transcript--subtitles" : ""}`}>
      <div className="mt-transcript-bar">
        <span className={`mt-asr-phase mt-asr-phase--${String(liveAudio.phase).toLowerCase()}`} role="status">
          <i /> {PHASE_LABEL[liveAudio.phase] || liveAudio.phase}
        </span>
        {running ? (
          <button type="button" onClick={liveAudio.stop}><Square size={12} /> Dừng ASR</button>
        ) : (
          <button type="button" disabled={!audioAvailable || !["IDLE", "STOPPED"].includes(liveAudio.phase)}
            onClick={liveAudio.start} title={audioAvailable ? "Bắt đầu chép lời trực tiếp" : "Bật micro trước"}>
            <Play size={12} /> Start ASR
          </button>
        )}
      </div>
      {liveAudio.error && <p className="mt-transcript-error" role="alert">{liveAudio.error}</p>}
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
