import assert from "node:assert/strict";
import { test } from "node:test";
import { activeGrants, endTurn, openMic, promoteWaiting, requireGrant } from "../multitrack/turns.js";
import { createChat } from "../chat/service.js";
import { registerLiveHandlers } from "../live/socketHandlers.js";

const meeting = () => ({ phase: "OPEN", owner: "host@x.test", moderators: [], turns: [] });

test("open mic: granted while a slot is free, waits when full, promoted when someone turns the mic off", () => {
  const state = meeting();
  const a = openMic(state, "a@x.test", "sa", 2);
  const b = openMic(state, "b@x.test", "sb", 2);
  const c = openMic(state, "c@x.test", "sc", 2);
  assert.ok(a.approvedAt && b.approvedAt, "first two get a slot without host approval");
  assert.equal(c.approvedAt, undefined, "third waits");
  assert.equal(activeGrants(state), 2);
  assert.doesNotThrow(() => requireGrant(state, "a@x.test", "sa", a.turn_id), "auto grant is a real speaking grant");

  assert.equal(openMic(state, "a@x.test", "sa", 2), a, "turning the mic on twice reuses the turn");

  endTurn(state, a.turn_id, "a@x.test", "sa", "FLUSHED"); // a turns the mic off
  const promoted = promoteWaiting(state, 2);
  assert.deepEqual(promoted.map((t) => t.participant_id), ["c@x.test"]);
  assert.equal(activeGrants(state), 2);

  assert.equal(openMic(state, "d@x.test", "sd", 5, false).approvedAt, undefined, "server-wide capacity is respected");
  state.phase = "FINALIZING";
  endTurn(state, b.turn_id, "b@x.test", "sb", "FLUSHED");
  assert.deepEqual(promoteWaiting(state, 5), [], "no promotion once the meeting is ending");
});

test("in-call chat: only people on the meeting roster can read or write", async () => {
  const rows = [];
  const col = async () => ({
    insertOne: async (r) => rows.push(r),
    findOne: async () => null,
    find: () => ({ sort() { return this; }, limit() { return this; }, toArray: async () => rows.slice() }),
    countDocuments: async () => 0,
    updateOne: async () => ({}),
  });
  const sent = [];
  const chat = createChat({
    messagesCollection: col,
    readsCollection: col,
    loadProjects: async () => [],
    loadMeeting: async (id) => (id === "m1"
      ? { meetId: "m1", name: "Weekly", owner: { emailId: "host@x.test" }, participants: ["host@x.test", "a@x.test"] }
      : null),
    io: { to: (room) => ({ emit: (event) => sent.push([room, event]) }) },
  });
  const msg = await chat.send("a@x.test", "meeting:m1", "hello");
  assert.equal(msg.text, "hello");
  assert.deepEqual(sent.map(([room]) => room).sort(), ["user:a@x.test", "user:host@x.test"]);
  await assert.rejects(chat.send("stranger@x.test", "meeting:m1", "hi"), /Conversation not found/);
  await assert.rejects(chat.listMessages("a@x.test", "meeting:nope"), /Conversation not found/);
});

test("live proposals: every participant can view, only the host decides", async () => {
  const handlers = {};
  const socket = {
    data: { meetingName: "a@x.test" },
    rooms: new Set(["pilot:m1"]),
    request: { session: { user: { emailId: "a@x.test" } } },
    on: (event, fn) => { handlers[event] = fn; },
  };
  const analyzer = { snapshot: async () => ({ proposals: [] }), decide: async () => ({ ok: true }) };
  registerLiveHandlers(socket, analyzer, {
    loadMeeting: async () => ({ owner: { emailId: "host@x.test" }, participants: ["host@x.test", "a@x.test"] }),
    verifyApplied: async () => null,
  });
  const call = (event, body) => new Promise((resolve) => handlers[event](body, resolve));
  assert.equal((await call("live:sync", { meetingId: "m1" })).ok, true);
  const decide = await call("live:dismiss", { meetingId: "m1", id: "p1" });
  assert.equal(decide.ok, false);
  assert.match(decide.message, /Only the host/);
});
