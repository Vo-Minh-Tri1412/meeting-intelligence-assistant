// Meeting socket reconnection; LiveKit owns media recovery.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createSocketReconnectPolicy } from "../src/components/meeting/connectionRecovery.js";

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

// ---------- wiring guard ----------
test("MeetingRoom joins the SFU and retains Socket.IO reconnection behavior", () => {
  const src = fs.readFileSync(new URL("../src/components/meeting/MeetingRoom.jsx", import.meta.url), "utf8");
  const multiTrackSrc = fs.readFileSync(new URL("../src/components/meeting/MultiTrackRoom.jsx", import.meta.url), "utf8");
  assert.match(src, /socket\.on\("disconnect", \(reason\)/);
  assert.match(src, /reconnectPolicy\.onDisconnect\(reason\)/);
  assert.match(src, /socket\.connect\(\)/);
  assert.match(src, /socket\.on\("connect", \(\) => \{\s*socket\.emit\("meeting:join"/);
  assert.match(src, /new Room\(\{ adaptiveStream: true, dynacast: true \}\)/);
  assert.match(src, /room\.connect\(media\.serverUrl, media\.token\)/);
  assert.doesNotMatch(src, /new RTCPeerConnection|meeting:(?:offer|answer|ice)/,
    "meeting media must be sent through the SFU, not peer-to-peer");
  assert.match(multiTrackSrc, /room\.connect\(connection\.serverUrl,connection\.token\)/);
  assert.doesNotMatch(multiTrackSrc, /new RTCPeerConnection|pilot:signal/,
    "multi-track media must also use the SFU");
});
