import test from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_ACCOUNTS, FIXTURE_MEETING_ID, FIXTURE_MEETING_PASSWORD, fixtureModeEnabled } from "../config/fixtureMode.js";
import { seedFixtureData } from "../config/memoryCollection.js";

test("fixture mode provides three short test accounts and one meeting", () => {
  const previous = process.env.DEV_NO_MONGO;
  process.env.DEV_NO_MONGO = "true";
  try {
    assert.equal(fixtureModeEnabled(), true);
    assert.deepEqual(
      FIXTURE_ACCOUNTS.map(({ displayName, password }) => [displayName, password]),
      [["AAA", "aaa"], ["BBB", "bbb"], ["CCC", "ccc"]],
    );
    assert.equal(FIXTURE_MEETING_PASSWORD, "123456");
    assert.equal(FIXTURE_MEETING_ID, "11111111-1111-4111-8111-111111111111");
  } finally {
    if (previous === undefined) delete process.env.DEV_NO_MONGO;
    else process.env.DEV_NO_MONGO = previous;
  }
});

test("fixture memory collection seeds users and meeting", async () => {
  process.env.DEV_NO_MONGO = "true";
  const { users, meetings } = seedFixtureData();
  const aaa = await users.findOne({ emailId: "aaa@test.local" });
  const meeting = await meetings.findOne({ meetId: FIXTURE_MEETING_ID });
  assert.equal(aaa.displayName, "AAA");
  assert.equal(meeting.owner.emailId, "aaa@test.local");
  assert.equal(meeting.captureMode, "MULTITRACK");
  assert.equal(meeting.micCapacity, 3);
  assert.equal(meeting.primaryStreaming, true);
  assert.deepEqual(meeting.participants, ["aaa@test.local", "bbb@test.local", "ccc@test.local"]);
  delete process.env.DEV_NO_MONGO;
});
