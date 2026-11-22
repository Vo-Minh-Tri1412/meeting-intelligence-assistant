// Meeting connection recovery: socket reconnects and WebRTC ICE restarts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  createIceRecovery, createSocketReconnectPolicy, isIceInitiator,
} from "../src/components/meeting/connectionRecovery.js";

function fakeClock() {
  let now = 0;
  const timers = new Set();
  return {
    setTimer(fn, ms) { const t = { fn, at: now + ms }; timers.add(t); return t; },
    clearTimer(t) { timers.delete(t); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = due.at;
        due.fn();
      }
      now = end;
    },
    get pending() { return timers.size; },
  };
}

// ---------- socket reconnect policy ----------
test("server-side disconnects are reconnected manually with capped backoff", () => {
  const p = createSocketReconnectPolicy({ baseDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 4 });
  assert.deepEqual(p.onDisconnect("io server disconnect"), { action: "reconnect", delayMs: 1000 });
  assert.deepEqual(p.onDisconnect("io server disconnect"), { action: "reconnect", delayMs: 2000 });
  assert.deepEqual(p.onDisconnect("io server disconnect"), { action: "reconnect", delayMs: 4000 });
  assert.deepEqual(p.onDisconnect("io server disconnect"), { action: "reconnect", delayMs: 4000 });
  assert.deepEqual(p.onDisconnect("io server disconnect"), { action: "give-up" });
});

test("a successful rejoin resets the reconnect budget", () => {
  const p = createSocketReconnectPolicy({ maxAttempts: 1 });
  assert.equal(p.onDisconnect("io server disconnect").action, "reconnect");
  p.onJoined();
  assert.equal(p.attempts, 0);
  assert.equal(p.onDisconnect("io server disconnect").action, "reconnect");
});

test("transport drops are left to Socket.IO; leaving on purpose does nothing", () => {
  const p = createSocketReconnectPolicy();
  for (const reason of ["transport close", "transport error", "ping timeout", "parse error"]) {
    assert.equal(p.onDisconnect(reason).action, "auto", reason);
  }
  assert.equal(p.onDisconnect("io client disconnect").action, "none");
  assert.equal(p.attempts, 0);
});

// ---------- ICE restart ----------
test("exactly one side of every peer pair initiates the ICE restart", () => {
  const ids = ["Rr3pZUOi71EWIXUvAAAD", "aXk2", "Zq9", "0abc", "socket-b", "socket-a"];
  for (const a of ids) {
    for (const b of ids) {
      if (a === b) continue;
      assert.notEqual(isIceInitiator(a, b), isIceInitiator(b, a), `${a} vs ${b}`);
    }
  }
});

function peerPair(clock, { initiatorRestarts }) {
  const log = [];
  const make = (name, isInitiator) => createIceRecovery({
    isInitiator,
    restart: (n) => { log.push(`${name}:restart#${n}`); initiatorRestarts?.(n); },
    giveUp: () => log.push(`${name}:give-up`),
    setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    failTimeoutMs: 15000, disconnectedGraceMs: 5000, maxRestarts: 3,
  });
  return { log, a: make("A", true), b: make("B", false) };
}

test("a failed connection is restarted once by the initiator and recovers", () => {
  const clock = fakeClock();
  const { log, a, b } = peerPair(clock, {});
  a.onStateChange("connected"); b.onStateChange("connected");
  a.onStateChange("failed"); b.onStateChange("failed");
  assert.deepEqual(log, ["A:restart#1"], "only the initiator sends an offer (no glare)");
  clock.advance(3000);
  a.onStateChange("connected"); b.onStateChange("connected");
  clock.advance(60000);
  assert.deepEqual(log, ["A:restart#1"], "no further restarts or give-up after recovery");
  assert.equal(a.attempts, 0);
  assert.equal(clock.pending, 0);
});

test("a short 'disconnected' blip recovers by itself without a restart", () => {
  const clock = fakeClock();
  const { log, a } = peerPair(clock, {});
  a.onStateChange("connected");
  a.onStateChange("disconnected");
  clock.advance(2000);
  a.onStateChange("connected");
  clock.advance(60000);
  assert.deepEqual(log, []);
});

test("staying 'disconnected' (e.g. Wi-Fi to 4G switch) triggers a restart", () => {
  const clock = fakeClock();
  const { log, a } = peerPair(clock, {});
  a.onStateChange("connected");
  a.onStateChange("disconnected");
  clock.advance(5000);
  assert.deepEqual(log, ["A:restart#1"]);
});

test("networks that block direct media give up after the restart budget with a clear outcome", () => {
  const clock = fakeClock();
  const { log, a, b } = peerPair(clock, {});
  a.onStateChange("failed"); b.onStateChange("failed");
  // Browsers re-report "failed" while an attempt is pending: it must not burn extra attempts.
  a.onStateChange("checking"); a.onStateChange("failed");
  clock.advance(15000 * 3);
  assert.deepEqual(log, ["A:restart#1", "A:restart#2", "A:restart#3", "A:give-up", "B:give-up"]);
  clock.advance(60000);
  assert.equal(log.length, 5, "nothing happens after giving up");
});

test("disposing (peer left / socket dropped) cancels pending restarts", () => {
  const clock = fakeClock();
  const { log, a } = peerPair(clock, {});
  a.onStateChange("failed");
  a.dispose();
  clock.advance(60000);
  a.onStateChange("failed");
  assert.deepEqual(log, ["A:restart#1"]);
  assert.equal(clock.pending, 0);
});

test("a closed connection stops recovery", () => {
  const clock = fakeClock();
  const { log, a } = peerPair(clock, {});
  a.onStateChange("disconnected");
  a.onStateChange("closed");
  clock.advance(60000);
  assert.deepEqual(log, []);
});

// ---------- wiring guard ----------
test("MeetingRoom wires reconnects, rejoin and ICE recovery", () => {
  const src = fs.readFileSync(new URL("../src/components/meeting/MeetingRoom.jsx", import.meta.url), "utf8");
  assert.match(src, /socket\.on\("disconnect", \(reason\)/);
  assert.match(src, /reconnectPolicy\.onDisconnect\(reason\)/);
  assert.match(src, /socket\.connect\(\)/);
  assert.match(src, /socket\.on\("connect", \(\) => \{\s*socket\.emit\("meeting:join"/);
  assert.match(src, /createOffer\(\{ iceRestart: true \}\)/);
  assert.match(src, /entry\.recovery\.onStateChange\(state\)/);
  assert.doesNotMatch(src, /if \(\["failed", "closed"\]\.includes\(pc\.connectionState\)\)/,
    "peers must not be dropped on the first ICE failure");
});
