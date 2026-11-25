import { useEffect, useRef, useState } from "react";
import { Brain, FileUp, FolderKanban, Play, Sparkles } from "lucide-react";
import ProposalReviewList from "../proposals/ProposalReviewList";
import {
  actionsError, analyzeTranscriptRun, localInputToIsoWithOffset,
} from "../../service/actionsApi";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";

const PRESETS = [
  {
    id: "mvp-deadlines",
    label: "1. Project Deadlines & Schedule",
    title: "MVP Azure Deployment & Sprint Demo Planning",
    startedLocal: "2026-11-07T09:00",
    text: `[00:08] Tri: Good morning team. Let's lock down our Computing Thinking MVP deliverables for next week.
[00:22] Tri: I will provision the Azure Ubuntu VM, configure Nginx HTTPS, and deploy the backend before Tuesday at 18:00.
[00:45] Quan: Sounds good. I will finish the ASR WER benchmark evaluation on the 21-minute recording by Wednesday at 12:00.
[01:12] Minh: Let's also schedule our live group rehearsal and sprint demo this Friday from 14:00 to 15:30 on Connect Room.`,
  },
  {
    id: "self-correction",
    label: "2. Self-Correction & Ambiguity",
    title: "QMSum-Style Revision & Missing Fields Check",
    startedLocal: "2026-11-07T10:00",
    text: `[00:10] Host: First, Quan will write the final architecture slides by Wednesday at 17:00.
[00:34] Quan: Wait, I am already running the DVC data pipeline all Wednesday. Can Minh take the slides instead?
[00:48] Minh: Sure, I will take ownership of the final architecture slides, and let's move the deadline to Thursday at 17:00 so it includes the Azure metrics.
[01:15] Host: Agreed, Minh owns the slides due Thursday 17:00. Also, someone should double-check the TURN firewall rules soon, and let's have a quick sync sometime next Monday afternoon.`,
  },
  {
    id: "workspace-mutation",
    label: "3. Update / Cancel Saved Items",
    title: "Follow-up Standup: Reschedule & Reprioritize",
    startedLocal: "2026-11-08T09:30",
    buildDynamicText: (tasks, events) => {
      const sampleTask = tasks.find((t) => t.status === "open");
      const sampleEvent = events.find((e) => e.status === "scheduled");
      const lines = [
        "[00:05] Tri: Quick follow-up on our current workspace board.",
      ];
      if (sampleTask) {
        lines.push(
          `[00:18] Tri: For our existing task "${sampleTask.title}", let's push its deadline to 2026-11-14T20:00:00+07:00 and assign ${sampleTask.owner || "Tri"} to include final smoke-test screenshots.`,
        );
      } else {
        lines.push(
          "[00:18] Tri: Approve a task first, then click this preset again to test updating or cancelling an existing MongoDB task!",
        );
      }
      if (sampleEvent) {
        lines.push(
          `[00:40] Minh: Also, we need to cancel the scheduled event "${sampleEvent.title}" because the lecture hall schedule changed.`,
        );
      } else {
        lines.push(
          "[00:40] Minh: Let's schedule an Azure cost review tomorrow from 10:00 to 10:45 on Google Meet.",
        );
      }
      return lines.join("\n");
    },
  },
];

export default function TranscriptLabPanel({
  tasks = [],
  events = [],
  runs = [],
  projects = [],
  selectedProjectId = "",
  onStateChanged,
}) {
  const t = useT();
  const fileRef = useRef(null);
  const [title, setTitle] = useState(PRESETS[0].title);
  const [runProjectId, setRunProjectId] = useState(selectedProjectId || "");
  const [startedLocal, setStartedLocal] = useState(PRESETS[0].startedLocal);
  const [rawText, setRawText] = useState(PRESETS[0].text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [activeRun, setActiveRun] = useState(() => runs[0] || null);
  const [highlightedSegment, setHighlightedSegment] = useState("");

  useEffect(() => {
    setRunProjectId(selectedProjectId || "");
  }, [selectedProjectId]);

  const applyPreset = (preset) => {
    setTitle(preset.title);
    setStartedLocal(preset.startedLocal);
    setRawText(preset.buildDynamicText ? preset.buildDynamicText(tasks, events) : preset.text);
    setError("");
  };

  const handleLoadTextFile = async (event) => {
    const picked = event.target.files?.[0];
    if (!picked) return;
    try {
      const content = await picked.text();
      setTitle(picked.name.replace(/\.[^.]+$/, ""));
      setRawText(content.slice(0, 55000));
      setError("");
    } catch {
      setError(t("Unable to read the selected text file."));
    } finally {
      event.target.value = "";
    }
  };

  const handleAnalyze = async (event) => {
    event.preventDefault();
    if (!rawText.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const created = await analyzeTranscriptRun({
        title: title.trim() || "Transcript lab analysis",
        profile: "deep",
        projectId: runProjectId || undefined,
        meetingStartedAt: localInputToIsoWithOffset(startedLocal),
        rawText,
      });
      setActiveRun(created);
      onStateChanged?.();
    } catch (err) {
      setError(actionsError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <form
        onSubmit={handleAnalyze}
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
              {t("Clean Input Benchmark Workbench")}
            </span>
            <h2 className="text-lg font-bold text-slate-900">{t("Analyze reliable transcripts directly")}</h2>
          </div>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <FileUp size={14} /> {t("Load .txt / .json")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.json,.md,.vtt,.srt"
            className="hidden"
            onChange={handleLoadTextFile}
          />
        </div>

        <p className="text-xs leading-relaxed text-slate-500">
          {t("Bypass microphone & ASR noise to independently evaluate Gemini’s reasoning summary and 6-operation proposals on gold transcripts (QMSum, AMI, MeetingBank, or bilingual meeting notes). Active workspace tasks (")}{tasks.filter((t) => t.status !== "cancelled").length}{t(") and scheduled events (")}{events.filter((e) => e.status !== "cancelled").length}{t(") are automatically passed as context.")}
        </p>

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={busy}
              onClick={() => applyPreset(preset)}
              className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <Sparkles size={12} /> {preset.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block text-xs font-semibold text-slate-700 sm:col-span-1">
            {t("Run title")}
            <input
              value={title}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs font-semibold text-slate-700">
            <span className="inline-flex items-center gap-1">
              <FolderKanban size={12} className="text-indigo-600" /> {t("Project context")}
            </span>
            <select
              value={runProjectId}
              disabled={busy}
              onChange={(e) => setRunProjectId(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
            >
              <option value="">{t("Personal workspace")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({(p.members || []).length})
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-semibold text-slate-700">
            {t("Meeting start time")}
            <input
              type="datetime-local"
              value={startedLocal}
              disabled={busy}
              onChange={(e) => setStartedLocal(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-900">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Brain size={14} className="text-indigo-700" /> {t("Gemini 3.5 Flash · HIGH Thinking (non-lite locked)")}
          </span>
          {runProjectId && (
            <span className="font-medium text-indigo-700">
              {t("Injecting project roster & prior summaries")}
            </span>
          )}
        </div>

        <label className="block text-xs font-semibold text-slate-700">
          {t("Transcript lines (supports")} <code className="font-mono">{t("[mm:ss] Speaker: text")}</code>, <code className="font-mono">{t("Speaker: text")}</code>{t(", or JSON segments)")}
          <textarea
            rows={11}
            required
            disabled={busy}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={t("[00:10] Tri: Let's finalize the deployment deadline by Friday 18:00.")}
            className="mt-1.5 block w-full rounded-xl border border-slate-300 p-3 font-mono text-xs leading-relaxed text-slate-900"
          />
        </label>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-slate-400">
            {rawText.length.toLocaleString(uiLocale())} {t("/ 55,000 chars")}
          </span>
          <button
            type="submit"
            disabled={busy || !rawText.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow hover:bg-indigo-700 disabled:opacity-60"
          >
            <Play size={14} />
            {busy ? i18nT("Running Gemini reasoning…") : i18nT("Run Gemini analysis")}
          </button>
        </div>

        {runs.length > 0 && (
          <div className="border-t border-slate-100 pt-3">
            <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {t("Recent Transcript Lab Runs (")}{runs.length})
            </span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {runs.slice(0, 8).map((run) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => setActiveRun(run)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    activeRun?.id === run.id
                      ? "border-indigo-500 bg-indigo-50 text-indigo-800"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {run.title} · {(run.profile || "fast").toUpperCase()} ({run.proposals?.length || 0})
                </button>
              ))}
            </div>
          </div>
        )}
      </form>

      <div className="space-y-4 lg:col-span-6">
        {!activeRun ? (
          <div className="flex h-full min-h-[360px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
            <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-indigo-50 text-indigo-600">
              <Brain size={24} />
            </div>
            <h3 className="text-base font-bold text-slate-900">{t("Ready to inspect Gemini reasoning & proposals")}</h3>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
              {t("Pick one of the benchmark presets on the left or paste any transcript, then click")} <strong>{t("Run Gemini analysis")}</strong> {t("to see step-by-step model reasoning and interactive action proposals.")}
            </p>
          </div>
        ) : (
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  {t("Analysis Output ·")} {new Date(activeRun.createdAt).toLocaleString(uiLocale())}
                </span>
                <h3 className="text-base font-bold text-slate-900">{activeRun.title}</h3>
              </div>
              <span className="rounded-full bg-indigo-100 px-2.5 py-1 text-[11px] font-bold text-indigo-800">
                {(activeRun.profile || "fast").toUpperCase()} · {activeRun.segmentCount || 0} {t("segments")}
              </span>
            </div>

            {activeRun.assistantError && (
              <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {activeRun.assistantError}
              </div>
            )}

            <ProposalReviewList
              profile="deep"
              thoughtSummary={activeRun.thoughtSummary}
              proposalBatch={activeRun.proposalBatch}
              proposals={activeRun.proposals || []}
              questions={activeRun.questions || []}
              assistantResponse={activeRun.assistantResponse}
              existingTasks={tasks}
              existingEvents={events}
              projects={projects}
              defaultProjectId={activeRun.projectId || runProjectId}
              sourceRunId={activeRun.id}
              onSeekSegment={(segmentId) => setHighlightedSegment(segmentId)}
              onStateChanged={onStateChanged}
            />

            {activeRun.transcript?.length > 0 && (
              <details className="rounded-xl border border-slate-200 bg-white p-3.5" open={Boolean(highlightedSegment)}>
                <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-slate-600">
                  {t("Authoritative Segment Map (")}{activeRun.transcript.length})
                </summary>
                <div className="mt-2.5 max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {activeRun.transcript.map((seg) => (
                    <div
                      key={seg.segment_id}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                        highlightedSegment === seg.segment_id
                          ? "border-indigo-400 bg-indigo-50"
                          : "border-slate-100 bg-slate-50"
                      }`}
                    >
                      <span className="font-mono text-[11px] font-semibold text-indigo-700">
                        {seg.segment_id}
                      </span>{" "}
                      <strong className="text-slate-800">{seg.speaker}:</strong>{" "}
                      <span className="text-slate-700">{seg.text}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
