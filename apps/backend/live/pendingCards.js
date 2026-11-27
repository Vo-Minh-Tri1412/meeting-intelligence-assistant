import { normalizeTitle } from "./dedupe.js";

const COMMON_FIELDS = ["title", "description"];
const TASK_FIELDS = [...COMMON_FIELDS, "owner", "deadline"];
const EVENT_FIELDS = [...COMMON_FIELDS, "start", "end", "participants", "location"];
const DATE_FIELDS = ["deadline", "start", "end"];
const EVIDENCE_FIELDS = new Set(["source_refs", "source_revision", "source_quote", "validated_clock", "final_transcript"]);
const STOP_WORDS = new Set(["cho", "cai", "viec", "buoi", "sang", "nay", "do", "the", "that", "this"]);
const CORRECTION = /(?:^|[^\p{L}\p{N}])(?:dời|đổi|sửa|lùi|chuyển|thay|sua|lui|chuyen|doi (?:lịch|lich|giờ|gio|ngày|ngay|hạn|han|người|nguoi|sang)|reschedule|move|change|reassign)(?=$|[^\p{L}\p{N}])/iu;

function fieldsFor(operation) {
  if (operation === "create_task" || operation === "update_task") return TASK_FIELDS;
  if (operation === "create_event" || operation === "update_event") return EVENT_FIELDS;
  return [];
}

export function hasCurrentEvidence(refs, segments) {
  return Array.isArray(refs) && refs.length > 0 && refs.every(ref => {
    const segment = segments.get(ref.segment_id);
    return segment?.is_final && segment.revision === ref.revision;
  });
}

export function changedEvidence(refs, segments, retracted) {
  return (Array.isArray(refs) ? refs : []).filter(ref => (
    (retracted.get(ref.segment_id) ?? 0) > ref.revision
    || (segments.get(ref.segment_id)?.revision ?? 0) > ref.revision
  ));
}

const searchTerms = text => normalizeTitle(text).split(" ")
  .filter(word => word.length >= 2 && !STOP_WORDS.has(word));

function matchingTitle(title, normalized, terms) {
  const phrase = normalizeTitle(title);
  if (phrase && ` ${normalized} `.includes(` ${phrase} `)) return 20;
  return [...new Set(searchTerms(title))].filter(word => terms.has(word)).length;
}

export function resolvesDraftTarget(candidates, update, batch) {
  const text = update.source_refs.map(ref => batch.get(ref.segment_id).text).join(" ");
  const normalized = normalizeTitle(text);
  const terms = new Set(searchTerms(text));
  const scored = candidates.map(card => ({
    id: card.card_id,
    score: text.includes(card.card_id) ? 100 : matchingTitle(card.title, normalized, terms),
  }));
  const own = scored.find(card => card.id === update.card_id);
  return own && scored.every(card => card === own || card.score < own.score);
}

export function restatesPendingCorrection(candidateCards, proposal, batch) {
  const title = normalizeTitle(proposal.title);
  const text = (proposal.source_refs || []).map(ref => batch.get(ref.segment_id)?.text || "").join(" ");
  return CORRECTION.test(text.normalize("NFC")) && candidateCards.some(card => (
    card.operation === proposal.operation && normalizeTitle(card.title) === title
  ));
}

export function selectPendingCards(cards, batch, segments, { allowRecheck, projectId, restrictedProject }) {
  const text = [...batch.values()].map(segment => segment.text).join(" ");
  const normalized = normalizeTitle(text);
  const terms = new Set(searchTerms(text));
  const correctionCue = CORRECTION.test(text.normalize("NFC"));
  const candidates = [];
  for (const card of cards.values()) {
    const { proposal } = card;
    const fields = fieldsFor(proposal.operation);
    if (card.status !== "pending" || !fields.length) continue;
    if (card.contextProjectId && projectId !== undefined && card.contextProjectId !== projectId) continue;
    if (restrictedProject && card.contextProjectId !== null) continue;
    const refs = proposal.source_refs || [];
    if (card.needsRecheck ? !allowRecheck : !hasCurrentEvidence(refs, segments)) continue;
    const score = matchingTitle(proposal.title, normalized, terms);
    const explicit = text.includes(card.id) || (proposal.target_id && text.includes(proposal.target_id));
    const correctionSource = card.needsRecheck && card.needsRecheck.some(ref => batch.has(ref.segment_id));
    if (!explicit && !score && !correctionCue && !correctionSource) continue;
    const candidate = {
      card_id: card.id, version: card.version ?? 1, operation: proposal.operation, title: proposal.title,
      ...(card.needsRecheck ? { needs_recheck: true } : {
        ...Object.fromEntries(fields.filter(key => key !== "title" && proposal[key] != null)
          .map(key => [key, typeof proposal[key] === "string" ? proposal[key].slice(0, 240) : proposal[key]])),
        source_refs: refs.slice(-5).map(({ segment_id, revision }) => ({ segment_id, revision })),
      }),
    };
    const last = refs.at(-1);
    if (last && !card.needsRecheck && !explicit && score < 2) {
      candidate.excerpt = segments.get(last.segment_id).text.slice(0, 200);
    }
    candidates.push({ candidate, score: score + (explicit ? 100 : 0) + (correctionSource ? 100 : 0), updatedAt: card.updatedAt || "" });
  }
  candidates.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt)
    || a.candidate.card_id.localeCompare(b.candidate.card_id));
  return { correctionCue, cards: candidates.slice(0, 3).map(({ candidate }) => candidate) };
}

function isIsoWithOffset(value) {
  return typeof value === "string"
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function patchPendingDraft(card, changes, refs) {
  const current = card.proposal;
  const allowed = fieldsFor(current.operation);
  const keys = Object.keys(changes || {});
  if (!keys.length || keys.some(key => !allowed.includes(key))) return null;
  for (const key of keys) {
    const value = changes[key];
    if (DATE_FIELDS.includes(key) && value !== null && !isIsoWithOffset(value)) return null;
    if (key === "title" && (typeof value !== "string" || !value.trim())) return null;
    if (key === "participants" && (!Array.isArray(value) || value.some(item => typeof item !== "string"))) return null;
    if (key !== "participants" && value !== null && typeof value !== "string") return null;
  }

  const recheck = Boolean(card.needsRecheck);
  if (recheck && allowed.some(key => current[key]?.length && !Object.hasOwn(changes, key))) return null;
  const proposal = { ...current };
  if (recheck) for (const key of allowed) delete proposal[key];
  Object.assign(proposal, changes);
  if (current.operation === "create_event" && (proposal.start == null || proposal.end == null)) return null;
  if (proposal.start && proposal.end && Date.parse(proposal.end) <= Date.parse(proposal.start)) return null;
  const missing = (current.missing_fields || []).filter(field => {
    if (recheck && EVIDENCE_FIELDS.has(field)) return false;
    return !Object.hasOwn(changes, field) || changes[field] == null || changes[field] === "";
  });
  const sourceRefs = new Map((recheck ? [] : current.source_refs || []).map(ref => [ref.segment_id, ref]));
  for (const ref of refs) sourceRefs.set(ref.segment_id, ref);
  return {
    ...proposal, source_refs: [...sourceRefs.values()], missing_fields: missing,
    status: missing.length ? "needs_clarification" : current.status === "needs_clarification" && !current.missing_fields?.length
      ? "needs_clarification" : "ready",
  };
}
