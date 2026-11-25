import assert from "node:assert/strict";
import test from "node:test";
import { createDailyMedia, dailyUserId } from "../multitrack/dailyMedia.js";

test("Daily pairs concurrent admissions with one private room and distinct short-lived tokens", async () => {
  const calls = [];
  const service = createDailyMedia({
    apiKey: "test-server-key",
    now: () => 1_800_000_000_000,
    async fetchImpl(url, options) {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      assert.equal(options.headers.Authorization, "Bearer test-server-key");
      if (url.endsWith("/rooms")) {
        assert.equal(body.privacy, "private");
        assert.equal(body.properties.sfu_switchover, 0.5);
        assert.equal(body.properties.enable_mesh_sfu, false);
        return Response.json({ name: body.name, privacy: "private", url: `https://test.daily.co/${body.name}` });
      }
      assert.equal(body.properties.room_name, "mia-room-1");
      assert.equal(body.properties.exp, 1_800_000_300);
      assert.equal(body.properties.is_owner, false);
      return Response.json({ token: `token-for-${body.properties.user_id}` });
    },
  });
  const [host, guest] = await Promise.all([service.authorize("room-1", "host"), service.authorize("room-1", "guest")]);
  assert.equal(calls.filter(({ url }) => url.endsWith("/rooms")).length, 1);
  assert.equal(host.url, guest.url);
  assert.equal(host.token, `token-for-${dailyUserId("room-1", "host")}`);
  assert.notEqual(host.token, guest.token);
});

test("Daily recovers an existing private room and refuses public rooms before minting tokens", async () => {
  let privacy = "private";
  const operations = [];
  const service = createDailyMedia({
    apiKey: "test-server-key",
    async fetchImpl(url, { method }) {
      operations.push(method);
      if (method === "POST" && url.endsWith("/rooms")) return Response.json({}, { status: 400 });
      if (method === "GET") return Response.json({ name: "mia-room-2", privacy, url: "https://test.daily.co/mia-room-2" });
      if (method === "DELETE") return Response.json({ deleted: true });
      return Response.json({ token: "join-token" });
    },
  });
  assert.equal((await service.authorize("room-2", "peer")).token, "join-token");
  privacy = "public";
  await assert.rejects(service.authorize("room-2", "peer"), /unexpected media room/);
  await service.close("room-2");
  assert.deepEqual(operations, ["POST", "GET", "POST", "POST", "GET", "DELETE"]);
});
