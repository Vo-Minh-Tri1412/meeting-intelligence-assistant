import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Brain, FolderKanban } from "lucide-react";
import SyncedTranscript from "./SyncedTranscript";
import MediaStatusBar from "./MediaStatusBar";
import ProposalReviewList from "./ProposalReviewList";
import MeetingLiveProposals from "./MeetingLiveProposals";
import {
  getActionsState, isoToLocalInput, localInputToIsoWithOffset,
} from "../../service/actionsApi";
import { updateMediaMeta } from "../../service/mediaApi";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

/** Post-meeting transcript, synthesized plan, and human-approved action execution. */
export default function MediaAnalysisPanel({
  media,
  initialTab = "transcript",
  currentTimeMs,
  onSeek,
  onRetry,
  onAnalyze,
  onMediaUpdated,
}) {
  const t = useT();
  const navigate = useNavigate();
  const [tab, setTab] = useState(initialTab);
  const [selectedProjectId, setSelectedProjectId] = useState(media.projectId || "");
  const [meetingStartedLocal, setMeetingStartedLocal] = useState(() =>
    isoToLocalInput(media.meetingStartedAt),
  );
  const [workspaceItems, setWorkspaceItems] = useState({ tasks: [], events: [], projects: [] });
  const transcript = media.transcript || [];
  const proposals = media.proposals || media.proposalBatch?.proposals || [];
  const hasAnalysisOutput = Boolean(media.assistantResponse || media.proposalBatch || media.thoughtSummary);
  const canApprove = media.canApproveProposals !== false;
  const hostLabel = media.hostLabel || i18nT("Meeting Host");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setSelectedProjectId(media.projectId || "");
    setMeetingStartedLocal(isoToLocalInput(media.meetingStartedAt));
  }, [media.id, media.projectId, media.meetingStartedAt]);

  const refreshWorkspaceItems = useCallback(async () => {
    try {
      const state = await getActionsState();
      setWorkspaceItems({
        tasks: state.tasks || [],
        events: state.events || [],
        projects: state.projects || [],
      });
    } catch {
      /* Non-fatal if session expired; approval call will surface auth message. */
    }
  }, []);

  useEffect(() => {
    refreshWorkspaceItems();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshWorkspaceItems();
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [refreshWorkspaceItems]);

  const handleProjectChange = async (nextProjectId) => {
    setSelectedProjectId(nextProjectId);
    try {
      const updated = await updateMediaMeta(media.id, { projectId: nextProjectId || null });
      onMediaUpdated?.(updated);
    } catch {
      /* Keep local selection so Re-synthesize still passes projectId */
    }
  };

  const handleSeekSegment = useCallback((segmentId) => {
    const found = transcript.find((line) => line.segment_id === segmentId || line.id === segmentId);
    if (found && onSeek) {
      onSeek((found.start_ms || 0) / 1000);
    }
  }, [transcript, onSeek]);

  return (
    <aside className="flex h-full min-h-0 flex-col bg-base-100" aria-label={t("Meeting results")}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 p-3" role="tablist">
        <div className="flex gap-2">
          {[
            ["transcript", t("Transcript ({count})", { count: transcript.length })],
            ["analysis", proposals.length ? t("Plan & Actions ({count})", { count: proposals.length }) : t("Plan & Actions")],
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
          {t("Tasks & Schedule →")}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "transcript" ? (
          transcript.length ? (
            <SyncedTranscript lines={transcript} currentTimeMs={currentTimeMs} onSeek={onSeek} />
          ) : (
            <p className="p-5 text-sm text-base-content/60">
              {media.status === "ready" ? i18nT("No speech detected in this recording.") : i18nT("Transcribing meeting audio…")}
            </p>
          )
        ) : (
          <div className="h-full overflow-y-auto space-y-4 p-4">
            {workspaceItems.projects.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-base-300 bg-base-200/40 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-base-content/80">
                  <FolderKanban size={14} className="text-primary" /> {t("Project context")}
                </span>
                <select
                  aria-label={t("Recording project context")}
                  disabled={!canApprove}
                  value={selectedProjectId}
                  onChange={(e) => handleProjectChange(e.target.value)}
                  className="select select-bordered select-xs max-w-[260px]"
                >
                  <option value="">{t("Personal / Meeting participants")}</option>
                  {workspaceItems.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({(p.members || []).length} {t("members)")}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {media.assistantError && (
              <p role="alert" className="rounded-xl bg-warning/10 p-3 text-sm">
                {media.assistantError} {t("The ASR transcript is preserved.")}
              </p>
            )}

            {!hasAnalysisOutput && !media.assistantError && (
              <div className="rounded-xl border border-base-300 bg-base-200/40 p-4 text-sm text-base-content/70">
                {["queued", "preparing", "transcribing", "analyzing"].includes(media.status)
                  ? i18nT("Synthesizing your post-meeting plan with Gemini 3.5 Flash (HIGH Thinking)…")
                  : i18nT("No AI plan has been generated for this recording yet.")}
              </div>
            )}

            {media.meetId && (
              <MeetingLiveProposals
                meetingId={media.meetId}
                existingTasks={workspaceItems.tasks}
                existingEvents={workspaceItems.events}
                projects={workspaceItems.projects}
                defaultProjectId={selectedProjectId}
                onStateChanged={refreshWorkspaceItems}
              />
            )}

            {hasAnalysisOutput && (
              <ProposalReviewList
                profile="deep"
                thoughtSummary={media.thoughtSummary}
                proposalBatch={media.proposalBatch}
                proposals={proposals}
                questions={media.questions || []}
                assistantResponse={media.assistantResponse}
                existingTasks={workspaceItems.tasks}
                existingEvents={workspaceItems.events}
                projects={workspaceItems.projects}
                defaultProjectId={selectedProjectId}
                canApprove={canApprove}
                hostLabel={hostLabel}
                sourceMediaId={media.id}
                onSeekSegment={handleSeekSegment}
                onStateChanged={refreshWorkspaceItems}
              />
            )}

            {canApprove && ["ready", "failed"].includes(media.status) && transcript.length > 0 && (
              hasAnalysisOutput ? (
                <details className="rounded-xl border border-base-300 bg-base-200/30 text-xs">
                  <summary className="cursor-pointer px-3 py-2 font-medium text-base-content/70">
                    {t("Re-run synthesis options (Gemini 3.5 Flash · HIGH)")}
                  </summary>
                  <div className="space-y-2.5 border-t border-base-300 p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="font-medium">
                        {t("Model & Reasoning")}
                        <div className="mt-1 inline-flex w-full items-center gap-1.5 rounded-lg border border-primary/20 bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary">
                          <Brain size={13} /> {t("Gemini 3.5 Flash · HIGH")}
                        </div>
                      </div>
                      <label className="font-medium">
                        {t("Meeting start time")}
                        <input
                          type="datetime-local"
                          aria-label={t("Meeting start time")}
                          value={meetingStartedLocal}
                          onChange={(event) => setMeetingStartedLocal(event.target.value)}
                          className="input input-bordered input-xs mt-1 w-full"
                        />
                      </label>
                    </div>
                    <button
                      onClick={() =>
                        onAnalyze({
                          profile: "deep",
                          projectId: selectedProjectId || null,
                          meetingStartedAt: localInputToIsoWithOffset(meetingStartedLocal),
                        })
                      }
                      className="btn btn-outline btn-xs w-full"
                    >
                      {t("Re-synthesize with project context")}
                    </button>
                  </div>
                </details>
              ) : (
                <button
                  onClick={() =>
                    onAnalyze({
                      profile: "deep",
                      projectId: selectedProjectId || null,
                      meetingStartedAt: localInputToIsoWithOffset(meetingStartedLocal),
                    })
                  }
                  className="btn btn-primary btn-sm w-full"
                >
                  {t("Generate meeting plan & actions (Gemini 3.5 Flash · HIGH)")}
                </button>
              )
            )}
          </div>
        )}
      </div>
      {media.errorMessage && media.status === "failed" && (
        <p role="alert" className="p-3 text-sm text-error">{media.errorMessage}</p>
      )}
      <MediaStatusBar status={media.status} onRetry={canApprove ? onRetry : undefined} />
    </aside>
  );
}
