// Pure helpers for the page shown after a meeting ends (summary + tasks/events, no transcript).

/** Which parts of the meeting outcome have something to show. */
export function outcomeSections(outcome) {
  const summary = outcome?.summary || {};
  return {
    summary: Boolean(summary.topics?.length || summary.text || summary.agendaDone?.length),
    items: Boolean(outcome?.tasks?.length || outcome?.events?.length),
    pending: Boolean(outcome?.pending?.length),
  };
}

/** Pending proposals after a decision: applied / dismissed ones leave the list. */
export function withoutDecided(pending = [], id, status) {
  return status === "pending" ? pending : pending.filter((card) => card.id !== id);
}
