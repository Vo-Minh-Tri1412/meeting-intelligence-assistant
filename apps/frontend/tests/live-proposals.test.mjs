import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPayloadFromCard, initialLiveState, liveReducer, secondsUntil, sortedCards,
} from "../src/components/meeting/live/liveState.js";

const card = (over = {}) => ({
  id: "live-1", status: "pending", version: 1, createdAt: "2026-11-11T08:00:00Z", updatedAt: "2026-11-11T08:00:00Z",
  proposal: { proposal_id: "live-1", operation: "create_event", title: "Họp lại thứ 6",
    start: "2026-11-13T09:00:00+07:00", end: "2026-11-13T10:00:00+07:00", participants: ["a@x.com"], source_refs: [{ segment_id: "s1" }] },
  ...over,
});

test("new and updated proposals raise one notification per card and count as unseen", () => {
  let s = liveReducer(initialLiveState, { type: "sync", isHost: true, cards: [], runs: [], status: { state: "idle" } });
  s = liveReducer(s, { type: "proposals", changes: [{ change: "new", card: card() }] });
  assert.deepEqual(s.unseen, ["live-1"]);
  assert.equal(s.notifications.length, 1);
  s = liveReducer(s, { type: "proposals", changes: [{ change: "updated", card: card({ version: 2, updatedAt: "2026-11-11T08:01:00Z" }) }] });
  assert.equal(s.notifications.length, 1);
  assert.equal(s.notifications[0].key, "live-1:2");
  assert.equal(s.cards["live-1"].version, 2);
  const stale = liveReducer(s, { type: "proposals", changes: [{ change: "updated", card: card() }] });
  assert.equal(stale, s);
});

test("decided cards leave unseen and toasts; seen clears both", () => {
  let s = liveReducer(initialLiveState, { type: "proposals", changes: [{ change: "new", card: card() }] });
  s = liveReducer(s, { type: "card", card: card({ status: "applied", updatedAt: "2026-11-11T08:02:00Z" }) });
  assert.deepEqual(s.unseen, []);
  assert.deepEqual(s.notifications, []);
  s = liveReducer(s, { type: "proposals", changes: [{ change: "new", card: card({ id: "live-2", proposal: { title: "B" } }) }] });
  s = liveReducer(s, { type: "seen" });
  assert.deepEqual([s.unseen, s.notifications], [[], []]);
});

test("runs are newest first and deduplicated", () => {
  let s = liveReducer(initialLiveState, { type: "run", run: { id: "r1" } });
  s = liveReducer(s, { type: "run", run: { id: "r2" } });
  s = liveReducer(s, { type: "run", run: { id: "r1", status: "ok" } });
  assert.deepEqual(s.runs.map((r) => r.id), ["r1", "r2"]);
});

test("history retains one successful summary across sync, failures and out-of-order events", () => {
  const first = { id: "r1", startedAt: "2026-11-27T02:01:00Z", status: "ok", summary: "First" };
  const second = { id: "r2", startedAt: "2026-11-27T02:02:00Z", status: "ok", summary: "Second" };
  const latest = { id: "r3", startedAt: "2026-11-27T02:03:00Z", status: "ok", summary: "Latest" };
  const failed = { id: "r4", startedAt: "2026-11-27T02:04:00Z", status: "failed", error: "Timeout" };
  let state = liveReducer(initialLiveState, { type: "sync", runs: [second, first] });
  assert.deepEqual(state.runs.map(({ summary }) => summary), ["Second", undefined]);

  for (const run of [latest, failed, second]) state = liveReducer(state, { type: "run", run });
  assert.deepEqual(state.runs.map(({ id }) => id), ["r4", "r3", "r2", "r1"]);
  assert.deepEqual(state.runs.map(({ summary }) => summary), [undefined, "Latest", undefined, undefined]);
  assert.equal(state.runs[0].error, "Timeout");
});

test("sortedCards puts pending first then most recently updated", () => {
  const s = liveReducer(initialLiveState, { type: "sync", cards: [
    card({ id: "a", status: "applied", updatedAt: "2026-11-11T09:00:00Z" }),
    card({ id: "b", updatedAt: "2026-11-11T08:00:00Z" }),
    card({ id: "c", updatedAt: "2026-11-11T08:30:00Z" }),
  ] });
  assert.deepEqual(sortedCards(s).map((c) => c.id), ["c", "b", "a"]);
});

test("apply payload uses card id, reviewed version and meeting id, event fields only", () => {
  const body = applyPayloadFromCard(card({ version: 3 }), "m1", { allowOverlap: true });
  assert.equal(body.proposalId, "live-1");
  assert.equal(body.expectedCardVersion, 3);
  assert.equal(body.sourceMeetingId, "m1");
  assert.equal(body.deadline, undefined);
  assert.equal(body.start, "2026-11-13T09:00:00+07:00");
  assert.equal(body.allowOverlap, true);
  assert.equal(secondsUntil("2026-11-11T08:00:10Z", Date.parse("2026-11-11T08:00:00Z")), 10);
  assert.equal(secondsUntil(null), null);
});

test("presentation groups new cards and ignores synchronization and duplicate events", () => {
  const one = card(), two = card({ id: "live-2" });
  let state = liveReducer(initialLiveState, { type: "sync", cards: [] });
  const batch = { type: "proposals", receivedAt: 20, changes: [one, two].map((card) => ({ change: "new", card })) };
  state = liveReducer(state, batch);
  assert.deepEqual(state.presentation.cardIds, [one.id, two.id]);
  assert.equal(liveReducer(state, batch), state);
  const approved = liveReducer(state, { type: "card", receivedAt: 30, card: {
    ...one, status: "applied", version: 2, appliedItemId: "task",
  } });
  assert.equal(approved.presentation.kind, "approved");
  assert.equal(liveReducer(approved, { type: "sync", cards: [one, two] }).presentation, null);
});
