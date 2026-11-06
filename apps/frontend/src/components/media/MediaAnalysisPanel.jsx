import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import SyncedTranscript from "./SyncedTranscript";
import MediaStatusBar from "./MediaStatusBar";
import ProposalReviewList from "./ProposalReviewList";
import {
  getActionsState, isoToLocalInput, localInputToIsoWithOffset,
} from "../../service/actionsApi";

/** Post-meeting transcript, synthesized plan, and human-approved action execution. */
export default function MediaAnalysisPanel({
  media,
  initialTab = "transcript",
  currentTimeMs,
  onSeek,
  onRetry,
  onAnalyze,
}) {
  const navigate = useNavigate();
  const [tab, setTab] = useState(initialTab);
  const [profile, setProfile] = useState(media.profile || "deep");
  const [meetingStartedLocal, setMeetingStartedLocal] = useState(() =>
    isoToLocalInput(media.meetingStartedAt),
  );
  const [workspaceItems, setWorkspaceItems] = useState({ tasks: [], events: [] });
  const transcript = media.transcript || [];
  const proposals = media.proposals || media.proposalBatch?.proposals || [];
  const hasAnalysisOutput = Boolean(media.assistantResponse || media.proposalBatch || media.thoughtSummary);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setProfile(media.profile || "deep");
    setMeetingStartedLocal(isoToLocalInput(media.meetingStartedAt));
  }, [media.id, media.profile, media.meetingStartedAt]);

  const refreshWorkspaceItems = useCallback(async () => {
    try {
      const state = await getActionsState();
      setWorkspaceItems({ tasks: state.tasks || [], events: state.events || [] });
    } catch {
      /* Non-fatal if session expired; approval call will surface auth message. */
    }
  }, []);

  useEffect(() => {
    refreshWorkspaceItems();
  }, [refreshWorkspaceItems]);

  const handleSeekSegment = useCallback((segmentId) => {
    const found = transcript.find((line) => line.segment_id === segmentId || line.id === segmentId);
    if (found && onSeek) {
      onSeek((found.start_ms || 0) / 1000);
    }
  }, [transcript, onSeek]);

  return (
    <aside className="flex h-full min-h-0 flex-col bg-base-100" aria-label="Meeting results">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 p-3" role="tablist">
        <div className="flex gap-2">
          {[
            ["transcript", `Transcript (${transcript.length})`],
            ["analysis", proposals.length ? `Plan & Actions (${proposals.length})` : "Plan & Actions"],
          ].map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`btn btn-sm rounded-full ${tab === id ? "btn-primary" : "btn-ghost"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => navigate("/workspace?view=tasks")}
          className="text-xs font-semibold text-primary hover:underline"
        >
          Tasks & Schedule →
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "transcript" ? (
          transcript.length ? (
            <SyncedTranscript lines={transcript} currentTimeMs={currentTimeMs} onSeek={onSeek} />
          ) : (
            <p className="p-5 text-sm text-base-content/60">
              {media.status === "ready" ? "No speech detected in this recording." : "Transcribing meeting audio…"}
            </p>
          )
        ) : (
          <div className="h-full overflow-y-auto space-y-4 p-4">
            {media.assistantError && (
              <p role="alert" className="rounded-xl bg-warning/10 p-3 text-sm">
                {media.assistantError} The ASR transcript is preserved.
              </p>
            )}

            {!hasAnalysisOutput && !media.assistantError && (
              <div className="rounded-xl border border-base-300 bg-base-200/40 p-4 text-sm text-base-content/70">
                {["queued", "preparing", "transcribing", "analyzing"].includes(media.status)
                  ? "Synthesizing your post-meeting plan and extracting tasks & calendar actions…"
                  : "No AI plan has been generated for this recording yet."}
              </div>
            )}

            {hasAnalysisOutput && (
              <ProposalReviewList
                profile={media.profile || profile}
                thoughtSummary={media.thoughtSummary}
                proposalBatch={media.proposalBatch}
                proposals={proposals}
                questions={media.questions || []}
                assistantResponse={media.assistantResponse}
                existingTasks={workspaceItems.tasks}
                existingEvents={workspaceItems.events}
                sourceMediaId={media.id}
                onSeekSegment={handleSeekSegment}
                onStateChanged={refreshWorkspaceItems}
              />
            )}

            {["ready", "failed"].includes(media.status) && transcript.length > 0 && (
              hasAnalysisOutput ? (
                <details className="rounded-xl border border-base-300 bg-base-200/30 text-xs">
                  <summary className="cursor-pointer px-3 py-2 font-medium text-base-content/70">
                    Re-run synthesis options
                  </summary>
                  <div className="space-y-2.5 border-t border-base-300 p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="font-medium">
                        Profile
                        <select
                          aria-label="Gemini profile"
                          value={profile}
                          onChange={(event) => setProfile(event.target.value)}
                          className="select select-bordered select-xs mt-1 w-full"
                        >
                          <option value="fast">Fast</option>
                          <option value="deep">Deep</option>
                        </select>
                      </label>
                      <label className="font-medium">
                        Meeting start time
                        <input
                          type="datetime-local"
                          aria-label="Meeting start time"
                          value={meetingStartedLocal}
                          onChange={(event) => setMeetingStartedLocal(event.target.value)}
                          className="input input-bordered input-xs mt-1 w-full"
                        />
                      </label>
                    </div>
                    <button
                      onClick={() =>
                        onAnalyze({
                          profile,
                          meetingStartedAt: localInputToIsoWithOffset(meetingStartedLocal),
                        })
                      }
                      className="btn btn-outline btn-xs w-full"
                    >
                      Re-synthesize plan
                    </button>
                  </div>
                </details>
              ) : (
                <button
                  onClick={() =>
                    onAnalyze({
                      profile,
                      meetingStartedAt: localInputToIsoWithOffset(meetingStartedLocal),
                    })
                  }
                  className="btn btn-primary btn-sm w-full"
                >
                  Generate meeting plan & actions
                </button>
              )
            )}
          </div>
        )}
      </div>
      {media.errorMessage && media.status === "failed" && (
        <p role="alert" className="p-3 text-sm text-error">{media.errorMessage}</p>
      )}
      <MediaStatusBar status={media.status} onRetry={onRetry} />
    </aside>
  );
}
