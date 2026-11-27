import test from "node:test";
import assert from "node:assert/strict";
import { assignedByName, assigneeNames, taskBucket } from "../src/components/workspace/taskBuckets.js";

const ME = "me@x.test";
const directory = { "an@x.test": { name: "An" }, "binh@x.test": { name: "Bình" }, "me@x.test": { name: "Me" } };

test("tabs: To-do / Assigned / Completed", () => {
  const given = { status: "open", createdByEmail: ME, assigneeEmails: ["an@x.test", "binh@x.test"] };
  assert.equal(taskBucket(given, ME), "assigned", "I gave it to other people");
  assert.equal(taskBucket({ ...given, assigneeEmails: ["an@x.test", ME] }, ME), "todo", "I am one of the assignees");
  assert.equal(taskBucket({ status: "open", createdByEmail: ME, assigneeEmails: [] }, ME), "todo", "unassigned");
  assert.equal(taskBucket({ status: "open", createdByEmail: "an@x.test", assigneeEmails: [ME] }, ME), "todo", "given to me");
  assert.equal(taskBucket({ ...given, status: "completed" }, ME), "done");
  // Older payloads without assigneeEmails fall back to the emails in the owner text.
  assert.equal(taskBucket({ status: "open", createdByEmail: ME, owner: "An <an@x.test>" }, ME), "assigned");
});

test("rows show names only, never emails", () => {
  const task = { createdByEmail: "an@x.test", assigneeEmails: ["binh@x.test", "c@x.test"], owner: "Bình <binh@x.test>, Chi <c@x.test>" };
  assert.equal(assigneeNames(task, directory), "Bình, Chi", "directory first, then the owner text");
  assert.equal(assignedByName(task, ME, directory), "An");
  assert.equal(assignedByName({ createdByEmail: ME }, ME, directory), "", "no label on your own tasks");
  assert.equal(assigneeNames({ assigneeEmails: ["zed@x.test"] }, {}), "zed", "unknown people fall back to the part before @");
});
