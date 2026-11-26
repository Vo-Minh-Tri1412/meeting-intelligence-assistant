import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryCollection } from "../config/memoryCollection.js";
import {
  AVATAR_MAX_BYTES, MAX_RECENT_AVATARS, cleanProfileColor, clearUserAvatar, getProfilesByEmails, getRecentAvatar,
  getUserAvatar, listRecentAvatars, parseAvatarDataUrl, publicProfileFields, updateUserAvatar, updateUserProfileColor,
  useRecentAvatar,
} from "../data/users.js";
import { buildMemberDirectory } from "../data/projects.js";

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function usersWith(rows) {
  const name = `avatar-users-${Math.random()}`;
  const col = createMemoryCollection(name);
  return { fn: async () => col, ready: Promise.all(rows.map((row) => col.insertOne(row))) };
}

test("parseAvatarDataUrl accepts small PNG/JPEG/WebP data URLs only", () => {
  const parsed = parseAvatarDataUrl(`data:image/png;base64,${PNG_1PX}`);
  assert.equal(parsed.type, "image/png");
  assert.ok(parsed.size > 0);
  assert.throws(() => parseAvatarDataUrl("data:image/svg+xml;base64,PHN2Zz4="), /PNG, JPEG or WebP/);
  assert.throws(() => parseAvatarDataUrl("https://example.com/a.png"), /PNG, JPEG or WebP/);
  const tooBig = Buffer.alloc(AVATAR_MAX_BYTES + 1).toString("base64");
  assert.throws(() => parseAvatarDataUrl(`data:image/jpeg;base64,${tooBig}`), /too large/);
});

test("profile colors must be #rrggbb", () => {
  assert.equal(cleanProfileColor("#AABBCC"), "#aabbcc");
  assert.equal(cleanProfileColor("red"), null);
  assert.equal(cleanProfileColor("#abc"), null);
});

test("avatar upload, lookup by email, directory fields and removal", async () => {
  const users = usersWith([
    { emailId: "a@x.com", displayName: "Alice" },
    { emailId: "b@x.com", displayName: "Bob" },
  ]);
  await users.ready;

  const saved = await updateUserAvatar("a@x.com", { dataUrl: `data:image/png;base64,${PNG_1PX}`, profileColor: "#E8C4D8" }, users.fn);
  assert.ok(saved.avatarVersion);
  assert.equal(saved.profileColor, "#e8c4d8");

  const avatar = await getUserAvatar("A@X.com", users.fn);
  assert.equal(avatar.type, "image/png");
  assert.deepEqual(avatar.buffer, Buffer.from(PNG_1PX, "base64"));

  const profiles = await getProfilesByEmails(["a@x.com", "b@x.com"], users.fn);
  assert.deepEqual(profiles["a@x.com"], { name: "Alice", avatarVersion: saved.avatarVersion, profileColor: "#e8c4d8" });
  assert.deepEqual(profiles["b@x.com"], { name: "Bob", avatarVersion: null, profileColor: null });

  // Meeting tiles read the avatar version + colour from the member directory.
  const directory = await buildMemberDirectory(["a@x.com"], [], users.fn);
  assert.equal(directory["a@x.com"].avatarVersion, saved.avatarVersion);
  assert.equal(directory["a@x.com"].profileColor, "#e8c4d8");

  await updateUserProfileColor("a@x.com", "#123456", users.fn);
  await clearUserAvatar("a@x.com", users.fn);
  assert.equal(await getUserAvatar("a@x.com", users.fn), null);
  const after = await getProfilesByEmails(["a@x.com"], users.fn);
  assert.deepEqual(after["a@x.com"], { name: "Alice", avatarVersion: null, profileColor: "#123456" });
  assert.deepEqual(publicProfileFields(null), { avatarVersion: null, profileColor: null });
});

test("recent avatars: newest first, at most 6, reusing one restores its colour and moves it to the front", async () => {
  const users = usersWith([{ emailId: "c@x.com", displayName: "Chi" }]);
  await users.ready;
  const colors = ["#000001", "#000002", "#000003", "#000004", "#000005", "#000006", "#000007"];
  for (const profileColor of colors) {
    await updateUserAvatar("c@x.com", { dataUrl: `data:image/png;base64,${PNG_1PX}`, profileColor }, users.fn);
  }
  let recent = await listRecentAvatars("c@x.com", users.fn);
  assert.equal(recent.length, MAX_RECENT_AVATARS);
  assert.deepEqual(recent.map((r) => r.color), ["#000007", "#000006", "#000005", "#000004", "#000003", "#000002"]);
  assert.ok(!("data" in recent[0]), "the list never carries image bytes");

  const oldest = recent.at(-1);
  const image = await getRecentAvatar("c@x.com", oldest.id, users.fn);
  assert.deepEqual(image.buffer, Buffer.from(PNG_1PX, "base64"));

  const reused = await useRecentAvatar("c@x.com", oldest.id, users.fn);
  assert.equal(reused.profileColor, "#000002");
  recent = await listRecentAvatars("c@x.com", users.fn);
  assert.equal(recent[0].id, oldest.id);
  assert.equal(recent.length, MAX_RECENT_AVATARS);
  await assert.rejects(useRecentAvatar("c@x.com", "missing", users.fn), /no longer available/);
  assert.equal(await getRecentAvatar("someone@x.com", oldest.id, users.fn), null, "only your own history");
});
