// Matching and merging of LLM proposals across periodic live-analysis runs.
// The LLM re-reads the whole transcript every run, so the same intent
// ("họp lại thứ 6") comes back with a new proposal_id each time.

const DAY_MS = 24 * 60 * 60 * 1000;
const COMPARED_FIELDS = [
  "operation", "target_id", "title", "description", "owner", "deadline",
  "task_status", "start", "end", "location", "participants", "status", "missing_fields",
];

export function normalizeTitle(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(text) {
  return new Set(normalizeTitle(text).split(" ").filter((t) => t.length >= 2));
}

export function titleSimilarity(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared += 1;
  const jaccard = shared / (A.size + B.size - shared);
  const containment = shared / Math.min(A.size, B.size);
  return Math.max(jaccard, containment >= 0.8 ? containment : 0);
}

function farApart(isoA, isoB, limitMs) {
  const a = Date.parse(isoA || "");
  const b = Date.parse(isoB || "");
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) > limitMs;
}

function sameDeliveryTask(oldDraft, newDraft) {
  const deliveryObject = (title) => /^(?:send|submit) (.+)$/.exec(normalizeTitle(title))?.[1];
  const subject = deliveryObject(oldDraft.title);
  if (!subject || subject !== deliveryObject(newDraft.title) || oldDraft.owner !== newDraft.owner) return false;
  const references = new Set((oldDraft.source_refs || []).map(({ segment_id }) => segment_id));
  return (newDraft.source_refs || []).some(({ segment_id }) => references.has(segment_id));
}

/** True when two drafts describe the same intended action. */
export function sameIntent(oldDraft, newDraft) {
  if (!oldDraft || !newDraft || oldDraft.operation !== newDraft.operation) return false;
  if (oldDraft.target_id && newDraft.target_id && oldDraft.target_id !== newDraft.target_id) return false;
  if (farApart(oldDraft.start, newDraft.start, DAY_MS)) return false;
  if (farApart(oldDraft.deadline, newDraft.deadline, 2 * DAY_MS)) return false;
  if (oldDraft.target_id && oldDraft.target_id === newDraft.target_id) return true;
  return titleSimilarity(oldDraft.title, newDraft.title) >= 0.6
    || (oldDraft.operation === "create_task" && sameDeliveryTask(oldDraft, newDraft));
}

/** Find the existing card a new draft belongs to. Pending cards win over decided ones. */
export function findMatchingCard(cards, draft) {
  const list = [...cards];
  const bySupersede = draft.supersedes_proposal_id
    && list.find((c) => (c.llmIds || []).includes(draft.supersedes_proposal_id));
  if (bySupersede) return bySupersede;
  const matches = list.filter((c) => sameIntent(c.proposal, draft));
  return matches.find((c) => c.status === "pending") || matches[0] || null;
}

export function draftChanged(oldDraft, newDraft) {
  return COMPARED_FIELDS.some(
    (key) => JSON.stringify(oldDraft?.[key] ?? null) !== JSON.stringify(newDraft?.[key] ?? null),
  );
}
