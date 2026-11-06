import { useState } from "react";
import SyncedTranscript from "./SyncedTranscript";
import MediaStatusBar from "./MediaStatusBar";

/** Real upload results; AI text does not fabricate task/calendar records. */
export default function MediaAnalysisPanel({ media, currentTimeMs, onSeek, onRetry, onAnalyze }) {
  const [tab, setTab] = useState("transcript");
  const [profile, setProfile] = useState(media.profile || "fast");
  const transcript = media.transcript || [];
  return (
    <aside className="flex h-full min-h-0 flex-col bg-base-100" aria-label="Kết quả xử lý media">
      <div className="flex shrink-0 gap-2 border-b border-base-300 p-3" role="tablist">
        {[['transcript', `Transcript (${transcript.length})`], ['analysis', 'Phân tích AI']].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`btn btn-sm rounded-full ${tab === id ? 'btn-primary' : 'btn-ghost'}`}>{label}</button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "transcript" ? (
          transcript.length ? <SyncedTranscript lines={transcript} currentTimeMs={currentTimeMs} onSeek={onSeek} /> :
            <p className="p-5 text-sm text-base-content/60">{media.status === 'ready' ? 'Không phát hiện lời nói trong tệp.' : 'Transcript sẽ xuất hiện khi ASR hoàn tất.'}</p>
        ) : (
          <div className="h-full overflow-y-auto space-y-4 p-4">
            <p className="text-xs text-base-content/60">Gemini phân tích transcript ASR. Kết quả là gợi ý, chưa tự tạo công việc hoặc lịch.</p>
            {media.assistantResponse && <div className="whitespace-pre-wrap break-words text-sm leading-relaxed" data-testid="assistant-response">{media.assistantResponse}</div>}
            {media.assistantError && <p role="alert" className="rounded-xl bg-warning/10 p-3 text-sm">{media.assistantError} Transcript vẫn được giữ lại.</p>}
            {!media.assistantResponse && !media.assistantError && <p className="text-sm text-base-content/60">{media.status === 'analyzing' ? 'Đang chờ Gemini trả kết quả…' : 'Chưa có kết quả phân tích AI.'}</p>}
            {['ready', 'failed'].includes(media.status) && transcript.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Profile Gemini" value={profile} onChange={(event) => setProfile(event.target.value)} className="select select-bordered select-sm">
                  <option value="fast">Fast</option><option value="deep">Deep</option>
                </select>
                <button onClick={() => onAnalyze(profile)} className="btn btn-primary btn-sm">{media.assistantStatus === 'completed' ? 'Phân tích lại bằng Gemini' : 'Phân tích bằng Gemini'}</button>
              </div>
            )}
          </div>
        )}
      </div>
      {media.errorMessage && media.status === 'failed' && <p role="alert" className="p-3 text-sm text-error">{media.errorMessage}</p>}
      <MediaStatusBar status={media.status} onRetry={onRetry} />
    </aside>
  );
}
