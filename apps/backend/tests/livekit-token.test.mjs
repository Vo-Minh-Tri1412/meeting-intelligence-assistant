import test from "node:test";
import assert from "node:assert/strict";
import { createLiveKitMediaToken } from "../meetings/livekit.js";

const config = {
  LIVEKIT_URL: "wss://media.example.test",
  LIVEKIT_API_KEY: "test-key",
  LIVEKIT_API_SECRET: "test-secret-with-enough-bytes-and-length",
};

test("LiveKit token is scoped to the authorized meeting and participant", async () => {
  const result = await createLiveKitMediaToken({
    meetingId: "meeting-123",
    identity: "member@example.test",
    displayName: "Meeting Member",
  }, config);
  const [, encodedPayload] = result.token.split(".");
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));

  assert.equal(result.serverUrl, config.LIVEKIT_URL);
  assert.equal(payload.sub, "member@example.test");
  assert.equal(payload.name, "Meeting Member");
  assert.equal(payload.video.room, "meeting:meeting-123");
  assert.equal(payload.video.roomJoin, true);
  assert.equal(payload.video.canPublish, true);
  assert.equal(payload.video.canSubscribe, true);
});

test("LiveKit token creation fails explicitly when the server is not configured", async () => {
  await assert.rejects(
    createLiveKitMediaToken({ meetingId: "meeting-123", identity: "member@example.test" }, {}),
    /LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET/,
  );
});
