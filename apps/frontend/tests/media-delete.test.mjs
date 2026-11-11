import test from "node:test";
import assert from "node:assert/strict";
import { canDeleteMedia, pruneSelection, selectableIds, toggleAll, toggleId } from "../src/components/workspace/mediaSelection.js";
import { emitMediaTrash, onMediaTrash, trashLabel } from "../src/service/mediaTrash.js";
import { onUndo, secondsLeft, showUndo } from "../src/service/undoBus.js";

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
  assert.equal(trashLabel(["Họp A", "Họp B"], "cuộc họp"), "Đã xóa 2 cuộc họp");
  assert.equal(trashLabel(["a", "b"], "task"), "Đã xóa 2 task");
  assert.equal(trashLabel(["Đồ án"], "dự án"), "Đã xóa “Đồ án”");
  assert.equal(trashLabel(["", ""], "dự án"), "Đã xóa 2 dự án");
  assert.equal(secondsLeft(10_000, 2_100), 8);
  assert.equal(secondsLeft(10_000, 20_000), 0);
});

test("undo requests carry their own undo action and countdown", async () => {
  const seen = [];
  const off = onUndo((notice) => seen.push(notice));
  let undone = 0;
  const before = Date.now();
  showUndo({ label: "Đã hủy sự kiện “Demo”", durationMs: 5000, undo: async () => { undone++; } });
  off();
  showUndo({ label: "not seen", undo: async () => {} });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].label, "Đã hủy sự kiện “Demo”");
  assert.ok(seen[0].undoUntil >= before + 5000);
  assert.equal(seen[0].restoredLabel, "Đã hoàn tác.");
  await seen[0].undo();
  assert.equal(undone, 1);
});

test("meetings: only meetings you host are selectable", () => {
  const me = "host@example.test";
  const rows = [{ meetId: "m1", owner: { emailId: "HOST@example.test" } }, { meetId: "m2", owner: { emailId: "x@y.z" } }]
    .map((m) => ({ id: m.meetId, isHost: m.owner.emailId.toLowerCase() === me }));
  assert.deepEqual([...toggleAll(new Set(), rows)], ["m1"]);
});
