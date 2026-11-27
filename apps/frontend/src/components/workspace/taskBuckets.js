// Which Tasks tab a task belongs to, and the names shown on its row (pure; unit-tested).

const lower = (value) => String(value || "").trim().toLowerCase();

/** Assignee emails of a task (from the server; older payloads fall back to the owner text). */
export function assigneesOf(task) {
  if (Array.isArray(task?.assigneeEmails)) return task.assigneeEmails.map(lower);
  return (String(task?.owner || "").match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map(lower);
}

/**
 * "done"     — completed (whoever finished it);
 * "assigned" — you created it and gave it only to other people;
 * "todo"     — everything else: yours, given to you, or unassigned.
 */
export function taskBucket(task, me) {
  if (task?.status === "completed") return "done";
  const mine = lower(me);
  const assignees = assigneesOf(task);
  if (lower(task?.createdByEmail) === mine && assignees.length && !assignees.includes(mine)) return "assigned";
  return "todo";
}

/** Display name for an email: member directory first, then the name written in the owner text. */
export function personName(email, directory = {}, ownerText = "") {
  const key = lower(email);
  if (!key) return "";
  const fromDirectory = directory?.[key]?.name;
  if (fromDirectory) return fromDirectory;
  for (const part of String(ownerText || "").split(/[,;]/)) {
    const match = /^\s*(.*?)\s*<\s*([^>]+)\s*>\s*$/.exec(part);
    if (match && lower(match[2]) === key && match[1]) return match[1];
  }
  return key.split("@")[0];
}

/** "An, Bình" — the people a task was given to (names only, never emails). */
export const assigneeNames = (task, directory) =>
  assigneesOf(task).map((email) => personName(email, directory, task?.owner)).join(", ");

/** Who gave you this task, or "" when you created it yourself. */
export function assignedByName(task, me, directory) {
  const creator = lower(task?.createdByEmail);
  if (!creator || creator === lower(me)) return "";
  return personName(creator, directory, task?.owner);
}
