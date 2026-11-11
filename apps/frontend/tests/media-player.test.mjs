import test from "node:test";
import assert from "node:assert/strict";
import { clampSeek, effectiveDuration, sameMedia } from "../src/hooks/mediaSource.js";

test("raw → indexed file of the same recording is an upgrade, another recording is not", () => {
  assert.equal(sameMedia("/media/a/content", "/media/a/content?v=123"), true);
  assert.equal(sameMedia("/media/a/content?v=1", "/media/a/content?v=2"), true);
  assert.equal(sameMedia("/media/a/content", "/media/b/content"), false);
  assert.equal(sameMedia(null, "/media/a/content"), false);
  assert.equal(sameMedia("/media/a/content", null), false);
});

test("Infinity/NaN duration from a raw WebM falls back to the server duration", () => {
  assert.equal(effectiveDuration(Infinity, 154.4), 154.4);
  assert.equal(effectiveDuration(NaN, 0), 0);
  assert.equal(effectiveDuration(120, 154.4), 120);
  assert.equal(effectiveDuration(Infinity, undefined), 0);
});

test("seeking with an unknown duration is not pinned to 0", () => {
  assert.equal(clampSeek(60, 0), 60);
  assert.equal(clampSeek(60, NaN), 60);
  assert.equal(clampSeek(200, 154), 154);
  assert.equal(clampSeek(-5, 154), 0);
  assert.equal(clampSeek(NaN, 154), 0);
});
