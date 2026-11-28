// Pure state for live LLM proposals in a meeting (driven by live:* socket events).
// Kept free of React so it can be unit tested with node --test.

export const initialLiveState = {
  ready: false,
  isHost: false,
  status: null,
  cards: {},
  runs: [],
  unseen: [],
  notifications: [],
  presentation: null,
};

const MAX_RUNS = 30;
const MAX_NOTIFICATIONS = 5;

function recentRuns(runs) {
  const recent = runs.sort((a, b) => {
    if (!a.startedAt || !b.startedAt) return 0;
    return b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id);
  }).slice(0, MAX_RUNS);
  const latestSummary = recent.find((run) => run.status === "ok" && typeof run.summary === "string" && run.summary.trim());
  return recent.map((run) => {
    if (run === latestSummary || !Object.hasOwn(run, "summary")) return run;
    const { summary, ...metadata } = run;
    return metadata;
  });
}

function upsertCard(cards, card) {
  const prev = cards[card.id];
  if (prev && (prev.version || 1) > (card.version || 1)) return cards;
  if (prev && prev.version === card.version && prev.status === card.status
      && prev.updatedAt === card.updatedAt) return cards;
  return { ...cards, [card.id]: card };
}

export function liveReducer(state, action) {
  switch (action.type) {
    case "sync": {
      const cards = {};
      for (const card of action.cards || []) cards[card.id] = card;
      return {
        ...state,
        ready: true,
        isHost: Boolean(action.isHost),
        status: action.status || null,
        cards,
        presentation: null,
        runs: recentRuns([...(action.runs || [])]),
        unseen: state.unseen.filter((id) => cards[id]?.status === "pending"),
      };
    }
    case "status":
      return { ...state, status: action.status };
    case "proposals": {
      let { cards, unseen, notifications } = state;
      const arrivals = [];
      for (const { change, card } of action.changes || []) {
        if (!card?.id || (change !== "new" && change !== "updated")) continue;
        const next = upsertCard(cards, card);
        if (next === cards) continue;
        cards = next;
        if (card.status !== "pending") continue;
        if (change === "new" && !state.cards[card.id]) arrivals.push(card.id);
        if (!unseen.includes(card.id)) unseen = [...unseen, card.id];
        const key = `${card.id}:${card.version}`;
        notifications = [
          ...notifications.filter((n) => n.cardId !== card.id),
          { key, cardId: card.id, change, title: card.proposal?.title || "" },
        ].slice(-MAX_NOTIFICATIONS);
      }
      if (cards === state.cards) return state;
      return {
        ...state, cards, unseen, notifications,
        ...(arrivals.length && { presentation: {
          id: arrivals.join(":"), kind: "proposals", cardIds: arrivals, at: action.receivedAt,
        } }),
      };
    }
    case "card": {
      const card = action.card;
      if (!card?.id) return state;
      const cards = upsertCard(state.cards, card);
      const saved = cards[card.id];
      const pending = saved.status === "pending";
      const approved = saved.status === "applied" && state.cards[card.id]?.status === "pending";
      return {
        ...state,
        cards,
        ...(approved && { presentation: {
          id: card.id + ":applied", kind: "approved", cardIds: [card.id], at: action.receivedAt,
        } }),
        unseen: pending ? state.unseen : state.unseen.filter((id) => id !== card.id),
        notifications: pending ? state.notifications : state.notifications.filter((n) => n.cardId !== card.id),
      };
    }
    case "run":
      return {
        ...state,
        runs: recentRuns([action.run, ...state.runs.filter((r) => r.id !== action.run.id)]),
      };
    case "seen":
      return state.unseen.length || state.notifications.length
        ? { ...state, unseen: [], notifications: [] }
        : state;
    case "closeToast":
      return { ...state, notifications: state.notifications.filter((n) => n.key !== action.key) };
    default:
      return state;
  }
}

const STATUS_ORDER = { pending: 0, applied: 1, dismissed: 2 };

/** Pending first, then newest change first. */
export function sortedCards(state) {
  return Object.values(state.cards).sort((a, b) =>
    (STATUS_ORDER[a.status] ?? 3) - (STATUS_ORDER[b.status] ?? 3)
    || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

export function secondsUntil(iso, nowMs = Date.now()) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - nowMs) / 1000)) : null;
}

/** Body for POST /actions/proposals/apply from a live card (LLM values, no edits). */
export function applyPayloadFromCard(card, meetingId, { allowOverlap = false } = {}) {
  const p = card.proposal || {};
  const isEvent = String(p.operation || "").endsWith("_event");
  return {
    proposalId: card.id,
    expectedCardVersion: card.version ?? 1,
    operation: p.operation,
    targetId: p.target_id || undefined,
    title: p.title,
    description: p.description || null,
    owner: isEvent ? undefined : p.owner || null,
    deadline: isEvent ? undefined : p.deadline || null,
    start: isEvent ? p.start || null : undefined,
    end: isEvent ? p.end || null : undefined,
    participants: isEvent ? p.participants || [] : undefined,
    location: isEvent ? p.location || null : undefined,
    sourceMeetingId: meetingId,
    sourceRefs: p.source_refs || [],
    allowOverlap,
  };
}

export function isLiveApprovalConflict(error) {
  const code = error?.response?.data?.code;
  return code === "LIVE_CARD_CHANGED" || code === "LIVE_CARD_NEEDS_RECHECK";
}
