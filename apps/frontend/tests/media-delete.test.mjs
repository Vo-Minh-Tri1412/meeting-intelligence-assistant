import test from "node:test";
import assert from "node:assert/strict";
import { canDeleteMedia, pruneSelection, selectableIds, toggleAll, toggleId } from "../src/components/workspace/mediaSelection.js";
import { emitMediaTrash, onMediaTrash, secondsLeft, trashLabel } from "../src/service/mediaTrash.js";

const items = [{ id: "a", isHost: true }, { id: "b" }, { id: "shared", isHost: false }];

test("only owner/host media is selectable for delete", () => {
  assert.equal(canDeleteMedia(items[2]), false);
  assert.deepEqual(selectableIds(items), ["a", "b"]);
});

test("toggle one, select all, then clear all", () => {
  let selected = toggleId(new Set(), "a");
  assert.deepEqual([...selected], ["a"]);
  selected = toggleAll(selected, items);
  assert.deepEqual([...selected].sort(), ["a", "b"], "shared item never selected");
  assert.equal(toggleAll(selected, items).size, 0);
  assert.equal(toggleId(selected, "a").has("a"), false);
});

test("selection drops items that disappeared or are not deletable", () => {
  const pruned = pruneSelection(new Set(["a", "gone", "shared"]), items);
  assert.deepEqual([...pruned], ["a"]);
});

test("trash notices reach every listener until unsubscribed", () => {
  const seen = [];
  const off = onMediaTrash((event) => seen.push(event));
  emitMediaTrash("trashed", { ids: ["a"], titles: ["Họp tuần"], undoUntil: 1 });
  off();
  emitMediaTrash("restored", { ids: ["a"] });
  assert.deepEqual(seen, [{ kind: "trashed", ids: ["a"], titles: ["Họp tuần"], undoUntil: 1 }]);
});

test("undo toast text and countdown", () => {
  assert.equal(trashLabel(["Họp tuần"]), "Đã xóa “Họp tuần”");
  assert.equal(trashLabel(["a", "b", "c"]), "Đã xóa 3 media");
  assert.equal(secondsLeft(10_000, 2_100), 8);
  assert.equal(secondsLeft(10_000, 20_000), 0);
});
