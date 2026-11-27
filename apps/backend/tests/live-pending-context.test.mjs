import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import express from "express";
import { actionsRouter } from "../actions/routes.js";
import { createMemoryCollection } from "../config/memoryCollection.js";
import { createLiveAnalyzer } from "../live/analyzer.js";
import { createLiveStore } from "../live/store.js";

const host = "host@example.test";
const meetingId = "meeting";
const friday = "2026-11-27T09:00:00+07:00";
const monday = "2026-11-30T09:00:00+07:00";
const mondayEnd = "2026-11-30T10:00:00+07:00";
const ref = (segment_id, revision = 1) => ({ segment_id, revision });
const segment = (segment_id, text, start_ms, revision = 1) => ({
  segment_id, text, start_ms, end_ms: start_ms + 1_000, revision,
  clock_status: "VALIDATED_RELATIVE", status: "FINAL", is_final: true,
});
const original = segment("initial", "Chốt demo thứ Sáu lúc 9 giờ đến 10 giờ.", 0);
const correction = segment("correction", "Dời lịch đó sang thứ Hai, giữ nguyên giờ.", 120_000);
const originalDraft = {
  proposal_id: "prop-1", operation: "create_event", title: "Demo cho khách", start: friday,
  end: "2026-11-27T10:00:00+07:00", participants: [host], status: "ready", source_refs: [ref("initial")],
};
const reply = (proposals = [], draft_updates = []) => ({
  proposal_batch: { proposals, result: proposals.length ? "proposals" : "no_change" }, draft_updates,
});

function setup(t, runJob, options = {}) {
  const privateScope = randomUUID();
  const collection = kind => async () => createMemoryCollection(`${privateScope}-${kind}`);
  const tasksCollection = collection("tasks");
  const eventsCollection = collection("events");
  const liveStore = createLiveStore({ proposalsCollection: collection("cards"), runsCollection: collection("runs") });
  const applied = async id => {
    const event = await (await eventsCollection()).findOne({ appliedProposalIds: { $in: [id] } });
    return event ? { kind: "event", id: event.id } : null;
  };
  const meeting = { owner: { emailId: host }, participants: [host], captureMode: "MULTITRACK" };
  const requests = [];
  const notifications = [];
  const analyzer = createLiveAnalyzer({
    io: { to: () => ({ emit: (event, data) => notifications.push({ event, data }) }) },
    store: liveStore, loadMeeting: async () => meeting, loadContext: async () => ({ tasks: [], events: [] }),
    runJob: payload => { requests.push(payload); return runJob(payload); },
    pendingContextEnabled: true, autoByDefault: false, roomSize: () => 1, verifyApplied: applied, ...options,
  });
  t.after(() => { for (const id of analyzer._states.keys()) analyzer.dispose(id); });
  const ingest = (segments, pendingSegmentIds, retractedRevisions = []) => analyzer.ingestMultiTrackSnapshot(meetingId, {
    segments, pendingSegmentIds, retractedRevisions, status: "COMPLETE", clockRevisionResets: 0,
    meetingStartedAt: "2026-11-26T10:00:00+07:00",
  });
  return { analyzer, ingest, requests, notifications, meeting, liveStore, tasksCollection, eventsCollection,
    runsCollection: collection("lab") };
}

async function createOriginal(f) {
  f.ingest([original], ["initial"]);
  assert.equal((await f.analyzer.analyzeNow(meetingId, host)).ok, true);
  const { cards } = await f.analyzer.snapshot(meetingId);
  return cards[0];
}

test("a late correction updates the stable card and preserves other fields and source evidence", async t => {
  const f = setup(t, ({ pendingCards }) => {
    if (!pendingCards.length) return reply([originalDraft]);
    const update = { changes: { start: monday, end: mondayEnd }, source_refs: [ref("correction")] };
    return reply([], [{ ...update, card_id: "foreign-card" }, { ...update, card_id: pendingCards[0].card_id }]);
  });
  const originalCard = await createOriginal(f);
  f.ingest([original, correction], ["correction"]);
  const result = await f.analyzer.analyzeNow(meetingId, host);
  assert.deepEqual(result.run.updatedIds, [originalCard.id]);
  assert.equal(result.run.draftContext.rejectedUpdates, 1);
  assert.equal(f.requests[1].contextSegments.length, 0);
  assert.equal(f.requests[1].pendingCards[0].card_id, originalCard.id);
  const { cards } = await f.analyzer.snapshot(meetingId);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].version, 2);
  assert.equal(cards[0].proposal.start, monday);
  assert.equal(cards[0].proposal.title, originalDraft.title);
  assert.deepEqual(cards[0].proposal.participants, [host]);
  assert.deepEqual(cards[0].proposal.source_refs.map(item => item.segment_id), ["initial", "correction"]);
});

test("a revision arriving in flight invalidates the card and an explicit recheck can recover it", async t => {
  let finish;
  const revised = segment("initial", "Chốt demo thứ Hai lúc 9 giờ đến 10 giờ.", 0, 2);
  const f = setup(t, ({ pendingCards, segments }) => {
    if (!pendingCards.length) return reply([originalDraft]);
    const card_id = pendingCards[0].card_id;
    if (segments[0]?.segment_id === "correction") return new Promise(resolve => { finish = resolve; });
    return reply([], [{ card_id, changes: {
      title: originalDraft.title, start: monday, end: mondayEnd, participants: [host],
    }, source_refs: [ref("initial", 2)] }]);
  });
  const card = await createOriginal(f);
  f.ingest([original, correction], ["correction"]);
  const inFlight = f.analyzer.analyzeNow(meetingId, host);
  while (!finish) await settled();
  f.ingest([revised, correction], []);
  finish(reply([], [{ card_id: card.id, changes: { start: monday, end: mondayEnd }, source_refs: [ref("correction")] }]));
  assert.deepEqual((await inFlight).run.updatedIds, []);
  const stale = f.analyzer.getCard(meetingId, card.id);
  assert.equal(stale.needsRecheck[0].segment_id, "initial");
  await assert.rejects(f.analyzer.approve(meetingId, card.id, stale.version, host, () => assert.fail("stale approval")), {
    code: "LIVE_CARD_NEEDS_RECHECK",
  });
  assert.deepEqual((await f.analyzer.analyzeNow(meetingId, host)).run.updatedIds, [card.id]);
  assert.equal(f.requests.at(-1).pendingCards[0].needs_recheck, true);
  assert.equal(Object.hasOwn(f.requests.at(-1).pendingCards[0], "start"), false);
  const recovered = f.analyzer.getCard(meetingId, card.id);
  assert.equal(recovered.needsRecheck, null);
  assert.equal(recovered.proposal.start, monday);
  assert.deepEqual(recovered.proposal.source_refs.map(({ segment_id, revision }) => ref(segment_id, revision)), [ref("initial", 2)]);
});

test("approval rejects an old version and repairs a partially persisted approval on retry", async t => {
  const f = setup(t, ({ pendingCards }) => pendingCards.length ? reply([], [{
    card_id: pendingCards[0].card_id, changes: { start: monday, end: mondayEnd }, source_refs: [ref("correction")],
  }]) : reply([originalDraft]));
  const card = await createOriginal(f);
  f.ingest([original, correction], ["correction"]);
  await f.analyzer.analyzeNow(meetingId, host);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { emailId: host } }; next(); });
  app.use(actionsRouter({
    tasksCollection: f.tasksCollection, eventsCollection: f.eventsCollection, runsCollection: f.runsCollection,
    loadMeeting: async () => f.meeting, runTranscriptJob: async () => ({}), approveLiveCard: f.analyzer.approve,
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));
  const current = f.analyzer.getCard(meetingId, card.id);
  const apply = (expectedCardVersion, sourceMeetingId = meetingId) => fetch(
    `http://127.0.0.1:${server.address().port}/proposals/apply`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        proposalId: card.id, expectedCardVersion, sourceMeetingId, operation: "create_event",
        title: current.proposal.title, start: current.proposal.start, end: current.proposal.end,
      }),
    },
  );
  const wrongRoom = await apply(current.version, "other-room");
  assert.equal(wrongRoom.status, 409);
  assert.equal((await apply(card.version)).status, 409);
  const replaceCard = f.liveStore.replaceCard;
  f.liveStore.replaceCard = async (next, expected) => {
    f.liveStore.replaceCard = replaceCard;
    if (next.status === "applied") throw new Error("Fixture card write failure");
    return replaceCard(next, expected);
  };
  assert.equal((await apply(current.version)).status, 503);
  assert.equal(f.analyzer.getCard(meetingId, card.id).status, "pending");
  const item = await (await f.eventsCollection()).findOne({});
  const replay = await apply(current.version);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).item.id, item.id);
  assert.equal(await (await f.eventsCollection()).countDocuments({}), 1);
  assert.equal(f.analyzer.getCard(meetingId, card.id).status, "applied");
  f.ingest([correction], [], [["initial", 2]]);
  await f.analyzer.snapshot(meetingId);
  assert.equal(f.analyzer.getCard(meetingId, card.id).needsRecheck, null);
});

test("a correction targets the stable id when separate model calls reuse prop-1", async t => {
  const other = segment("review", "Chốt lịch review nội bộ thứ Sáu lúc 9 giờ.", 60_000);
  const named = segment("named", "Dời demo cho khách sang thứ Hai.", 180_000);
  const f = setup(t, ({ segments, pendingCards }) => {
    if (segments[0].segment_id === "initial") return reply([originalDraft]);
    if (segments[0].segment_id === "review") return reply([{
      ...originalDraft, title: "Review nội bộ", source_refs: [ref("review")],
    }]);
    return reply([], [{ card_id: pendingCards.find(candidate => candidate.title === originalDraft.title).card_id,
      changes: { start: monday, end: mondayEnd }, source_refs: [ref("named")] }]);
  });
  const demo = await createOriginal(f);
  f.ingest([original, other], ["review"]);
  const { run: secondRun } = await f.analyzer.analyzeNow(meetingId, host);
  const [reviewId] = secondRun.newIds;
  assert.deepEqual(f.analyzer.getCard(meetingId, reviewId).llmIds, ["prop-1"]);
  f.ingest([original, other, named], ["named"]);
  const { run } = await f.analyzer.analyzeNow(meetingId, host);
  assert.deepEqual(run.updatedIds, [demo.id]);
  assert.equal(f.analyzer.getCard(meetingId, reviewId).proposal.start, friday);
});

test("retractions mark a pending card without calling the worker", async t => {
  const f = setup(t, () => reply([originalDraft]));
  const card = await createOriginal(f);
  f.ingest([], [], [["initial", 2]]);
  const { cards } = await f.analyzer.snapshot(meetingId);
  assert.equal(cards[0].id, card.id);
  assert.equal(cards[0].needsRecheck[0].segment_id, "initial");
  assert.equal(f.requests.length, 1);
  assert(f.notifications.some(({ event, data }) => event === "live:proposal-status" && data.card.needsRecheck));
});

test("a model guess is rejected when two cards have the same title", async t => {
  const another = segment("other", "Demo cho khách thứ Sáu tại phòng hai.", 2_000);
  const f = setup(t, ({ pendingCards }) => {
    if (!pendingCards.length) return reply([originalDraft, {
      ...originalDraft, proposal_id: "prop-2", operation: "update_event", target_id: "event-two",
      location: "Phòng hai", source_refs: [ref("other")],
    }]);
    return reply([{ ...originalDraft, start: monday, end: mondayEnd, source_refs: [ref("correction")] }], [{
      card_id: pendingCards[0].card_id, changes: { start: monday, end: mondayEnd }, source_refs: [ref("correction")],
    }]);
  });
  f.ingest([original, another], ["initial", "other"]);
  await f.analyzer.analyzeNow(meetingId, host);
  f.ingest([original, another, correction], ["correction"]);
  const { run } = await f.analyzer.analyzeNow(meetingId, host);
  assert.equal(f.requests[1].pendingCards.length, 2);
  assert.deepEqual(run.updatedIds, []);
  assert.deepEqual(run.newIds, []);
  assert.equal(run.result, "needs_clarification");
  assert.equal(run.questions.length, 1);
});

test("an active router still skips a suspected correction and records it", async t => {
  let time = 10_000;
  const f = setup(t, () => reply([originalDraft]), {
    router: async () => ({ decision: "non", qualified: true }), now: () => time, tickMs: 10,
    defaultIntervalMs: 30_000,
  });
  await createOriginal(f);
  f.ingest([original, correction], ["correction"]);
  f.analyzer.updateSettings(meetingId, { auto: true });
  time += 35_000;
  for (let attempt = 0; attempt < 200 && !f.notifications.some(item => item.data.status === "skipped"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const skipped = f.notifications.find(item => item.event === "live:run" && item.data.status === "skipped");
  assert.equal(skipped?.data.draftContext.suspectedRouterSkip, 1);
  assert.equal(f.requests.length, 1);
});
