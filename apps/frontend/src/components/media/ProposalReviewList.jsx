import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Brain, Calendar, CheckCircle2, ChevronDown, ChevronRight,
  Clock, ExternalLink, FolderKanban, HelpCircle, ListTodo, XCircle,
} from "lucide-react";
import {
  actionsError, applyProposal, isoToLocalInput, localInputToIsoWithOffset,
} from "../../service/actionsApi";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";
import { uiLocale } from "../../i18n/locale.js";

const OPERATION_META = {
  create_task: { label: "CREATE TASK", badge: "bg-indigo-100 text-indigo-800 border-indigo-200", kind: "task" },
  update_task: { label: "UPDATE TASK", badge: "bg-amber-100 text-amber-900 border-amber-200", kind: "task" },
  cancel_task: { label: "CANCEL TASK", badge: "bg-rose-100 text-rose-800 border-rose-200", kind: "task" },
  create_event: { label: "SCHEDULE EVENT", badge: "bg-emerald-100 text-emerald-800 border-emerald-200", kind: "event" },
  update_event: { label: "RESCHEDULE EVENT", badge: "bg-cyan-100 text-cyan-900 border-cyan-200", kind: "event" },
  cancel_event: { label: "CANCEL EVENT", badge: "bg-rose-100 text-rose-800 border-rose-200", kind: "event" },
};

export function ProposalCard({
  proposal,
  existingTasks = [],
  existingEvents = [],
  projects = [],
  defaultProjectId = "",
  canApprove = true,
  appliedIds,
  sourceMediaId,
  sourceRunId,
  sourceMeetingId = null,
  onSeekSegment,
  onApplied,
  onDismiss = null,
}) {
  const t = useT();
  const meta = OPERATION_META[proposal.operation] || OPERATION_META.create_task;
  const isEvent = meta.kind === "event";
  const needsTarget = proposal.operation.startsWith("update_") || proposal.operation.startsWith("cancel_");
  const isCancel = proposal.operation.startsWith("cancel_");
  const alreadySaved = appliedIds.has(proposal.proposal_id);
  const readOnly = !canApprove;

  const [title, setTitle] = useState(proposal.title || "");
  const [owner, setOwner] = useState(proposal.owner || "");
  const [deadlineLocal, setDeadlineLocal] = useState(() => isoToLocalInput(proposal.deadline));
  const [startLocal, setStartLocal] = useState(() => isoToLocalInput(proposal.start));
  const [endLocal, setEndLocal] = useState(() => isoToLocalInput(proposal.end));
  const [participantsText, setParticipantsText] = useState(() => (proposal.participants || []).join(", "));
  const [location, setLocation] = useState(proposal.location || "");
  const [description, setDescription] = useState(proposal.description || "");
  const [targetId, setTargetId] = useState(proposal.target_id || "");
  const [projectId, setProjectId] = useState(defaultProjectId || "");

  const [submitting, setSubmitting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [savedRecord, setSavedRecord] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [overlapConflicts, setOverlapConflicts] = useState([]);

  useEffect(() => {
    setTitle(proposal.title || "");
    setOwner(proposal.owner || "");
    setDeadlineLocal(isoToLocalInput(proposal.deadline));
    setStartLocal(isoToLocalInput(proposal.start));
    setEndLocal(isoToLocalInput(proposal.end));
    setParticipantsText((proposal.participants || []).join(", "));
    setLocation(proposal.location || "");
    setDescription(proposal.description || "");
    setTargetId(proposal.target_id || "");
    setErrorMsg("");
    setOverlapConflicts([]);
  }, [proposal]);

  useEffect(() => {
    if (!alreadySaved && !savedRecord) {
      setProjectId(defaultProjectId || "");
    }
  }, [defaultProjectId, alreadySaved, savedRecord]);

  const memberSuggestions = useMemo(() => {
    const activeProj = projectId ? projects.find((p) => p.id === projectId) : null;
    const pool = activeProj ? activeProj.members || [] : projects.flatMap((p) => p.members || []);
    const seen = new Set();
    const list = [];
    for (const m of pool) {
      const formatted = m.email ? `${m.name} <${m.email}>` : m.name;
      if (formatted && !seen.has(formatted)) {
        seen.add(formatted);
        list.push(formatted);
      }
    }
    return list;
  }, [projects, projectId]);

  if (dismissed) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
        <span>{t("Dismissed proposal:")} <strong>{proposal.title}</strong></span>
        <button type="button" className="font-semibold text-indigo-600 hover:underline" onClick={() => setDismissed(false)}>
          {t("Undo")}
        </button>
      </div>
    );
  }

  const handleApprove = async (allowOverlap = false) => {
    setSubmitting(true);
    setErrorMsg("");
    try {
      const payload = {
        proposalId: proposal.proposal_id,
        operation: proposal.operation,
        targetId: needsTarget ? targetId : undefined,
        title: title.trim(),
        description: description.trim() || null,
        owner: !isEvent ? (owner.trim() || null) : undefined,
        deadline: !isEvent ? localInputToIsoWithOffset(deadlineLocal) : undefined,
        start: isEvent ? localInputToIsoWithOffset(startLocal) : undefined,
        end: isEvent ? localInputToIsoWithOffset(endLocal) : undefined,
        participants: isEvent
          ? participantsText.split(",").map((item) => item.trim()).filter(Boolean)
          : undefined,
        location: isEvent ? (location.trim() || null) : undefined,
        projectId: projectId || undefined,
        sourceMediaId: sourceMediaId || null,
        sourceRunId: sourceRunId || null,
        sourceMeetingId: sourceMeetingId || undefined,
        sourceRefs: proposal.source_refs || [],
        allowOverlap,
      };
      const response = await applyProposal(payload);
      setOverlapConflicts([]);
      setSavedRecord(response.item);
      onApplied?.(proposal.proposal_id, response);
    } catch (err) {
      if (err.response?.status === 409 && err.response?.data?.code === "EVENT_OVERLAP") {
        setOverlapConflicts(err.response.data.conflicts || []);
        setErrorMsg(err.response.data.msg);
      } else {
        setErrorMsg(actionsError(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const targetOptions = isEvent ? existingEvents : existingTasks;
  const isApproved = alreadySaved || Boolean(savedRecord);

  return (
    <article
      className={`rounded-xl border p-4 shadow-sm transition ${
        isApproved ? "border-emerald-300 bg-emerald-50/40" : "border-slate-200 bg-white"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${meta.badge}`}>
            {isEvent ? <Calendar size={12} /> : <ListTodo size={12} />}
            {i18nT(meta.label)}
          </span>
          {proposal.status === "needs_clarification" && !isApproved && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
              <HelpCircle size={12} /> {t("Needs clarification")}
            </span>
          )}
          {isApproved && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
              <CheckCircle2 size={12} /> {readOnly ? i18nT("Approved by host · Synced") : i18nT("Saved to workspace")}
            </span>
          )}
          {!isApproved && readOnly && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              <Clock size={12} /> {t("Awaiting host approval")}
            </span>
          )}
        </div>
        <span className="font-mono text-[11px] text-slate-400">{proposal.proposal_id}</span>
      </div>

      {proposal.missing_fields?.length > 0 && !isApproved && (
        <div className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
          {t("Unresolved fields to review before saving:")} <strong>{proposal.missing_fields.join(", ")}</strong>
        </div>
      )}

      <div className="mt-3 grid gap-2.5">
        {needsTarget && (
          <label className="block text-xs font-medium text-slate-700">
            {t("Target")} {isEvent ? "scheduled event" : "workspace task"}
            <select
              disabled={isApproved || submitting || readOnly}
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
            >
              <option value="">{t("-- Select existing")} {isEvent ? "event" : "task"} --</option>
              {targetOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} ({item.status})
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="block text-xs font-medium text-slate-700">
          {t("Title")}
          <input
            disabled={isApproved || submitting || isCancel || readOnly}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
          />
        </label>

        {!isCancel && projects.length > 0 && (
          <label className="block text-xs font-medium text-slate-700">
            <span className="inline-flex items-center gap-1">
              <FolderKanban size={12} className="text-indigo-600" /> {t("Project scope")}
            </span>
            <select
              disabled={isApproved || submitting || readOnly}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
            >
              <option value="">{t("Personal workspace (no shared project)")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({(p.members || []).length} {t("members)")}
                </option>
              ))}
            </select>
          </label>
        )}

        {!isCancel && !isEvent && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              {t("Assignee / Owner")}
              <input
                list={`owner-suggestions-${proposal.proposal_id}`}
                disabled={isApproved || submitting || readOnly}
                value={owner}
                placeholder={t("e.g. Minh Tri <vmtriz234@gmail.com>")}
                onChange={(e) => setOwner(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
              {memberSuggestions.length > 0 && (
                <datalist id={`owner-suggestions-${proposal.proposal_id}`}>
                  {memberSuggestions.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              )}
            </label>
            <label className="block text-xs font-medium text-slate-700">
              {t("Deadline (optional)")}
              <input
                type="datetime-local"
                disabled={isApproved || submitting || readOnly}
                value={deadlineLocal}
                onChange={(e) => setDeadlineLocal(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
            </label>
          </div>
        )}

        {!isCancel && isEvent && (
          <>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-700">
                {t("Start time *")}
                <input
                  type="datetime-local"
                  disabled={isApproved || submitting || readOnly}
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                {t("End time *")}
                <input
                  type="datetime-local"
                  disabled={isApproved || submitting || readOnly}
                  value={endLocal}
                  onChange={(e) => setEndLocal(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-700">
                {t("Participants (comma-separated)")}
                <input
                  disabled={isApproved || submitting || readOnly}
                  value={participantsText}
                  placeholder={t("e.g. Tri, Quan")}
                  onChange={(e) => setParticipantsText(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                {t("Location / Meeting link")}
                <input
                  disabled={isApproved || submitting || readOnly}
                  value={location}
                  placeholder={t("e.g. Connect Room / Google Meet")}
                  onChange={(e) => setLocation(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </label>
            </div>
          </>
        )}

        {!isCancel && (
          <label className="block text-xs font-medium text-slate-700">
            {t("Notes / Acceptance criteria")}
            <textarea
              rows={2}
              disabled={isApproved || submitting || readOnly}
              value={description}
              placeholder={t("Optional context grounded in the transcript")}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
        )}
      </div>

      {proposal.source_refs?.length > 0 && (
        <div className="mt-3 rounded-lg border-l-2 border-indigo-400 bg-slate-50 p-2.5 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-slate-700">{t("Evidence:")}</span>
            {proposal.source_refs.map((ref) => (
              <button
                key={`${ref.segment_id}-${ref.revision}`}
                type="button"
                onClick={() => onSeekSegment?.(ref.segment_id)}
                className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-700 hover:bg-indigo-100"
                title={onSeekSegment ? i18nT("Jump to this transcript segment") : ref.segment_id}
              >
                <Clock size={10} />
                {ref.segment_id} (v{ref.revision || 1})
                {onSeekSegment && <ExternalLink size={10} />}
              </button>
            ))}
          </div>
          {proposal.source_refs.some((r) => r.quote) && (
            <p className="mt-1.5 italic text-slate-600">
              “{proposal.source_refs.map((r) => r.quote).filter(Boolean).join(" … ")}”
            </p>
          )}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-medium">{errorMsg}</p>
              {overlapConflicts.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-[11px]">
                  {overlapConflicts.map((conflict) => (
                    <li key={conflict.id}>
                      {conflict.title} ({new Date(conflict.start).toLocaleString(uiLocale())} – {new Date(conflict.end).toLocaleTimeString(uiLocale())})
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {overlapConflicts.length > 0 && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleApprove(true)}
              className="mt-2 rounded-md bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700"
            >
              {t("Confirm overlap & schedule anyway")}
            </button>
          )}
        </div>
      )}

      {!isApproved && !readOnly && (
        <div className="mt-3 flex items-center justify-end gap-2 border-t border-slate-100 pt-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={() => (onDismiss ? onDismiss() : setDismissed(true))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <XCircle size={13} /> {t("Dismiss")}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleApprove(false)}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
          >
            <CheckCircle2 size={13} />
            {submitting ? i18nT("Saving…") : i18nT("Approve & save")}
          </button>
        </div>
      )}
    </article>
  );
}

export default function ProposalReviewList({
  profile = "deep",
  thoughtSummary,
  proposalBatch,
  proposals = [],
  questions = [],
  assistantResponse,
  existingTasks = [],
  existingEvents = [],
  projects = [],
  defaultProjectId = "",
  canApprove = true,
  hostLabel = "Meeting Host",
  sourceMediaId = null,
  sourceRunId = null,
  onSeekSegment,
  onStateChanged,
}) {
  const t = useT();
  const [showThoughts, setShowThoughts] = useState(true);
  const [localApplied, setLocalApplied] = useState(() => new Set());

  const appliedIds = useMemo(() => {
    const ids = new Set(localApplied);
    existingTasks.forEach((task) => (task.appliedProposalIds || []).forEach((id) => ids.add(id)));
    existingEvents.forEach((ev) => (ev.appliedProposalIds || []).forEach((id) => ids.add(id)));
    return ids;
  }, [existingTasks, existingEvents, localApplied]);

  const summaryText = proposalBatch?.summary || assistantResponse || "";
  const effectiveProposals = proposalBatch?.proposals || proposals || [];
  const effectiveQuestions = proposalBatch?.questions || questions || [];

  const handleApplied = (proposalId, response) => {
    setLocalApplied((prev) => new Set(prev).add(proposalId));
    onStateChanged?.(response);
  };

  return (
    <div className="space-y-4 text-left">
      {thoughtSummary && (
        <section className="rounded-xl border border-violet-200 bg-violet-50/60 p-3.5">
          <button
            type="button"
            onClick={() => setShowThoughts((value) => !value)}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-violet-900">
              <Brain size={15} className="text-violet-700" />
              {t("Gemini 3.5 Flash Reasoning · HIGH Thinking")}
            </span>
            {showThoughts ? <ChevronDown size={15} className="text-violet-700" /> : <ChevronRight size={15} className="text-violet-700" />}
          </button>
          {showThoughts && (
            <div
              data-testid="gemini-thought-summary"
              className="mt-2.5 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white/80 p-3 font-mono text-xs leading-relaxed text-slate-700 border border-violet-100"
            >
              {thoughtSummary}
            </div>
          )}
        </section>
      )}

      {summaryText && (
        <section className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm" data-testid="assistant-response">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {t("Executive Summary")}
            </span>
            {proposalBatch?.result && (
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                {proposalBatch.result}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
            {proposalBatch?.summary ? proposalBatch.summary : summaryText}
          </p>
        </section>
      )}

      {effectiveQuestions.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-amber-900">
            <HelpCircle size={15} />
            {t("Clarification Questions (")}{effectiveQuestions.length})
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-amber-950">
            {effectiveQuestions.map((question, idx) => (
              <li key={idx}>{question}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        {!canApprove && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs leading-relaxed text-indigo-950">
            <strong>{t("Participant view (Host-governed approval):")}</strong> {t("Proposals are reviewed and approved by")}{" "}
            <strong>{hostLabel}</strong>{t(". Every task or calendar event approved by the host syncs automatically to your")}{" "}
            <strong>{t("Tasks & deadlines")}</strong> {t("and")} <strong>{t("Schedule")}</strong> {t("calendar.")}
          </div>
        )}
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            {t("Action Proposals (")}{effectiveProposals.length})
          </h3>
          <span className="text-[11px] text-slate-400">
            {canApprove ? i18nT("Host approval required") : i18nT("Managed by {hostLabel}", { hostLabel })}
          </span>
        </div>

        {effectiveProposals.length > 0 ? (
          effectiveProposals.map((item) => (
            <ProposalCard
              key={item.proposal_id}
              proposal={item}
              existingTasks={existingTasks}
              existingEvents={existingEvents}
              projects={projects}
              defaultProjectId={defaultProjectId}
              canApprove={canApprove}
              appliedIds={appliedIds}
              sourceMediaId={sourceMediaId}
              sourceRunId={sourceRunId}
              onSeekSegment={onSeekSegment}
              onApplied={handleApplied}
            />
          ))
        ) : (
          summaryText && (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
              {t("No structured task or calendar proposals were generated from this transcript. If this recording was analyzed with an older text-only version, click")} <strong>{t("Re-analyze with Gemini")}</strong> {t("to generate structured action cards and reasoning.")}
            </p>
          )
        )}
      </section>
    </div>
  );
}
