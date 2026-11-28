// What a meeting produced, for the page people see after it ends: the AI summary, the tasks and
// events approved from it, and the AI proposals still waiting for the host. No transcript text.

const topicsOf = (recap) => (recap?.topics || [])
  .filter(({ title, summary }) => title || summary)
  .map(({ title, summary }) => ({ title: title || "", summary: summary || "" }));

function summaryOf(record, insight, runs, finalRecapJob) {
  const storedReview = insight?.finalRecap;
  const sameJob = !finalRecapJob?.jobId || storedReview?.jobId === finalRecapJob.jobId;
  const samePolicy = !finalRecapJob?.policyVersion || storedReview?.policyVersion === finalRecapJob.policyVersion;
  const review = sameJob && samePolicy ? storedReview : null;
  const reviewStatus = review?.status ?? finalRecapJob?.status;
  const reviewed = review?.status === "completed" ? review.recap : null;
  const recap = reviewStatus ? reviewed : insight?.recap;
  const topics = topicsOf(recap);
  const agendaTitles = new Map((record.agenda || []).map((item) => [item.id, item.title]));
  const agendaDone = (recap?.agendaProgress || [])
    .map(({ itemId }) => agendaTitles.get(itemId)).filter(Boolean);
  const latestRun = !reviewStatus && runs.find((run) =>
    run.status === "ok" && run.result !== "no_change"
      && (run.result !== "needs_clarification" || run.newIds?.length || run.updatedIds?.length)
      && String(run.summary || "").trim());
  return {
    topics,
    agendaDone,
    // Meeting insights may be off; the latest proposal run still says what was decided.
    text: topics.length ? null : (latestRun?.summary?.trim() || null),
    partial: Boolean(recap?.partial || reviewed?.partial),
    ...(reviewStatus && { reviewStatus }),
    ...(reviewStatus === "pending" && finalRecapJob?.stage && { reviewStage: finalRecapJob.stage }),
  };
}

const taskView = (row) => ({
  id: row.id, title: row.title, owner: row.owner || null, deadline: row.deadline || null,
  status: row.status || "open", projectId: row.projectId || null,
});
const eventView = (row) => ({
  id: row.id, title: row.title, start: row.start, end: row.end, location: row.location || null,
  participants: row.participants || [], status: row.status || "scheduled", projectId: row.projectId || null,
});
const proposalView = (card) => ({
  id: card.id, status: card.status, version: card.version || 1, conflicts: card.conflicts || [],
  ...(card.needsRecheck ? { needsRecheck: true } : {}),
  proposal: card.proposal,
});

export function createMeetingOutcome({ liveProposals, liveRuns, liveInsights, tasks, events }) {
  return async function meetingOutcome(record, finalRecapJob = null) {
    const meetingId = record.meetId;
    const [cards, runs, insight] = await Promise.all([
      (await liveProposals()).find({ meetingId }).sort({ createdAt: 1 }).limit(500).toArray(),
      (await liveRuns()).find({ meetingId }).sort({ startedAt: -1 }).limit(20).toArray(),
      (await liveInsights()).findOne({ _id: meetingId }),
    ]);
    // Older items have no sourceMeetingId; the proposal they were applied from still links them.
    const linked = { $or: [{ sourceMeetingId: meetingId }, { appliedProposalIds: { $in: cards.map(({ id }) => id) } }] };
    const [taskRows, eventRows] = await Promise.all([
      (await tasks()).find(linked).sort({ createdAt: 1 }).limit(200).toArray(),
      (await events()).find(linked).sort({ start: 1 }).limit(200).toArray(),
    ]);
    // Only the host applies meeting proposals: an item linked through a proposal id alone counts
    // only when the host created it.
    const host = String(record.owner?.emailId || "").trim().toLowerCase();
    const fromMeeting = (row) => row.sourceMeetingId === meetingId
      || (host && String(row.ownerEmail || "").trim().toLowerCase() === host);
    const live = (rows) => rows.filter((row) => !row.deletedAt && row.status !== "cancelled" && fromMeeting(row));
    return {
      meetingId,
      title: record.name || "",
      summary: summaryOf(record, insight, runs, finalRecapJob),
      tasks: live(taskRows).map(taskView),
      events: live(eventRows).map(eventView),
      pending: cards.filter((card) => card.status === "pending").map(proposalView),
    };
  };
}
