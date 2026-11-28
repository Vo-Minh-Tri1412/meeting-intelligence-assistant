import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  activeSpeakersSummary, micPhase, myTurn, nameFor, participantsView, sharedElapsedSec,
} from "../src/components/meeting/call/callModel.mjs";

test("mic button: off → waiting / starting → live → stopping, independent of the camera", () => {
  assert.equal(micPhase({ wanted: false, turn: null, capture: "IDLE" }), "off");
  assert.equal(micPhase({ wanted: true, turn: { turn_id: "t" }, capture: "IDLE" }), "waiting", "no free slot yet");
  assert.equal(micPhase({ wanted: true, turn: { turn_id: "t", approvedAt: 1 }, capture: "STARTING" }), "live");
  assert.equal(micPhase({ wanted: true, turn: { approvedAt: 1 }, capture: "PCM_SAVED" }), "live");
  assert.equal(micPhase({ wanted: false, turn: null, capture: "FLUSHING" }), "stopping");
  assert.equal(micPhase({ wanted: true, turn: { approvedAt: 1 }, capture: "FAILED" }), "live");
  assert.equal(micPhase({ wanted: true, turn: null, capture: "FAILED" }), "starting");
  assert.deepEqual(myTurn({ turns: [{ turn_id: "a" }, { turn_id: "b", mine: true }] }), { turn_id: "b", mine: true });
});

test("participants: roster + connected people with mic, waiting, host and moderator flags", () => {
  const status = {
    roster: ["host@x.test", "a@x.test", "b@x.test"],
    mic_on: ["a@x.test"],
    waiting: ["b@x.test"],
    moderators: ["a@x.test"],
    turns: [{ participant_id: "a@x.test", turn_id: "ta" }, { participant_id: "b@x.test", turn_id: "tb" }],
  };
  const directory = { "a@x.test": { name: "Anh" } };
  const list = participantsView(status, [{ id: "s1", name: "a@x.test" }], "host@x.test", directory, "host@x.test");
  assert.equal(list[0].isMe, true);
  assert.equal(list[0].isHost, true);
  const a = list.find((p) => p.email === "a@x.test");
  assert.deepEqual([a.name, a.micOn, a.isModerator, a.connected, a.turnId], ["Anh", true, true, true, "ta"]);
  const b = list.find((p) => p.email === "b@x.test");
  assert.deepEqual([b.waiting, b.connected], [true, false]);
  assert.equal(nameFor("someone@x.test"), "someone");
});

test("multi-track meetings open the call screen; ?qa=1 keeps the ASR QA view", () => {
  const entry = fs.readFileSync(new URL("../src/components/meeting/MeetingRoom.jsx", import.meta.url), "utf8");
  assert.ok(entry.includes("<MultiTrackCall") && entry.includes('get("qa") === "1"'));
  const hook = fs.readFileSync(new URL("../src/components/meeting/call/useMultiTrackCall.js", import.meta.url), "utf8");
  assert.ok(hook.includes("toggleMic") && hook.includes("toggleCam"), "mic and camera have separate toggles");
  assert.ok(hook.includes('"pilot:open-mic"'), "mic on asks for an automatic speaking grant");
});

test("the call stays mounted in a dock while workspace routes render", () => {
  const routes = fs.readFileSync(new URL("../src/app/routes.jsx", import.meta.url), "utf8");
  assert.match(routes, /const activeCallId = routeMeetingId \|\| dockedCallId/);
  assert.match(routes, /setDockedCallId\(meetingId\)/);
  assert.match(routes, /<MeetingRoom[\s\S]*meetingId=\{activeCallId\}/);
  assert.match(routes, /meeting-call-dock/);
});

test("camera / mic errors become actionable hints, all translated", async () => {
  const { mediaErrorKey } = await import("../src/components/meeting/call/callModel.mjs");
  const vi = (await import("../src/i18n/vi.js")).default;
  const env = { isSecureContext: true, navigator: { mediaDevices: {} } };
  const err = (name, message = "") => Object.assign(new Error(message), { name });
  const keys = [
    mediaErrorKey(err("NotAllowedError", "Permission denied"), "camera", env),
    mediaErrorKey(err("NotAllowedError", "Permission denied by system"), "camera", env),
    mediaErrorKey(err("NotReadableError", "Could not start video source"), "camera", env),
    mediaErrorKey(err("NotFoundError"), "microphone", env),
    mediaErrorKey(err("TypeError"), "camera", { isSecureContext: false }),
  ];
  assert.match(keys[0], /browser blocked the camera/);
  assert.match(keys[1], /Windows is blocking the camera/);
  assert.match(keys[2], /used by another app/);
  assert.match(keys[4], /HTTPS/);
  for (const key of keys) assert.ok(key in vi.strings, key);
});

test("sharedElapsedSec synchronizes recorded time across skewed client clocks", () => {
  const started = "2026-11-25T10:00:00.000Z";
  const nowA = Date.parse("2026-11-25T10:02:05.000Z");
  const nowB = Date.parse("2026-11-25T10:05:05.000Z"); // client B clock is 3 min ahead
  const serverNow = Date.parse("2026-11-25T10:02:05.000Z");
  assert.equal(sharedElapsedSec({ recording_started_at: started }, nowA, serverNow - nowA), 125);
  assert.equal(sharedElapsedSec({ recording_started_at: started }, nowB, serverNow - nowB), 125);
  assert.equal(sharedElapsedSec({ created_at: started }, nowA, 0), 125);
  assert.equal(sharedElapsedSec({}, nowA, 0), 0);
});

test("activeSpeakersSummary formats who is talking concisely", () => {
  assert.equal(activeSpeakersSummary([]), "");
  assert.equal(activeSpeakersSummary(["Alice"]), "Alice");
  assert.equal(activeSpeakersSummary(["Alice", "Alice", "Bob"]), "Alice, Bob");
  assert.equal(activeSpeakersSummary(["Alice", "Bob", "Carol"]), "Alice, Bob +1");
});
