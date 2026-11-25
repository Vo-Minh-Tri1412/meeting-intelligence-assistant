import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createDailyTransport, DAILY_BILLING_REQUIRED } from "../src/components/meeting/call/dailyTransport.js";

class Call extends EventEmitter {
  constructor() {
    super();
    this.calls = [];
    this.topology = "sfu";
  }
  async join(options) { this.calls.push(["join", options]); }
  async getNetworkTopology() { return { topology: this.topology }; }
  participants() { return { local: { local: true } }; }
  async setInputDevicesAsync(options) { this.calls.push(["devices", options]); }
  setLocalAudio(enabled) { this.calls.push(["audio", enabled]); }
  setLocalVideo(enabled) { this.calls.push(["video", enabled]); }
  async destroy() { this.calls.push(["destroy"]); }
}
const options = { onParticipants() {}, onLost() {}, onError() { assert.fail("unexpected media error"); } };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const track = () => ({ readyState: "live", clone: track, stop() { this.readyState = "ended"; } });

test("Daily publishes only the granted microphone and never stops the recording track", async () => {
  const call = new Call();
  const transport = createDailyTransport(call, options);
  const mic = track();
  await transport.join({ url: "https://test.daily.co/m", token: "ephemeral" });
  assert.equal(call.calls[0][1].audioSource, false);
  assert.equal(call.calls[0][1].videoSource, false);
  transport.sync(mic, null);
  await tick();
  const clone = call.calls.find(([method]) => method === "devices")[1].audioSource;
  assert.notEqual(clone, mic);
  assert.deepEqual(call.calls.at(-1), ["audio", true]);
  transport.sync(null, null);
  assert.equal(clone.readyState, "ended");
  await tick();
  assert.deepEqual(call.calls.at(-1), ["devices", { audioSource: false }]);
  await transport.destroy();
  assert.equal(mic.readyState, "live");
});

test("Daily refuses non-SFU connections and reports the account payment blocker", async () => {
  const call = new Call();
  call.topology = "peer";
  const transport = createDailyTransport(call, options);
  await assert.rejects(transport.join({}), /did not connect through SFU/);
  await transport.destroy();

  const blocked = new Call();
  blocked.join = async () => {
    blocked.emit("error", { errorMsg: "account-missing-payment-method" });
    throw Error("join failed");
  };
  const failed = createDailyTransport(blocked, options);
  await assert.rejects(failed.join({}), { message: DAILY_BILLING_REQUIRED });
  await failed.destroy();
});
