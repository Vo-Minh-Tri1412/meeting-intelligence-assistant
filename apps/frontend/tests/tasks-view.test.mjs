import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

test("Tasks & deadlines and Schedule are one Tasks view: list by default, calendar on demand", () => {
  const ws = read("../src/components/workspace/Workspace.jsx");
  assert.match(ws, /\["Tasks", FiCheckCircle, openTasksCount\]/);
  assert.doesNotMatch(ws, /"Tasks & deadlines"|\["Schedule", FiCalendar/);
  // Old links still work: ?view=tasks opens the list, ?view=schedule the calendar.
  assert.match(ws, /tasks: "Tasks",\s*\n\s*schedule: "Tasks",/);
  assert.match(ws, /useState\(searchParams\.get\("view"\) === "schedule" \? "calendar" : "list"\)/);
  assert.match(ws, /activeView === "Tasks" && taskMode === "calendar" \? \(\s*<>\s*\{taskModeSwitch\}\s*<ScheduleCalendar/);
  assert.match(ws, /onClick=\{\(\) => openNewTaskModal\(\)\}>\s*<FiPlus \/> \{t\("New task"\)\}/);
  // List rows: To-do shows created + due dates, Completed only the completion date.
  assert.match(ws, /\{t\("Created:"\)\} \{formatMeetingTime\(task\.createdAt\)\}/);
  assert.match(ws, /\{t\("Due:"\)\} \{task\.deadline \? formatMeetingTime\(task\.deadline\) : i18nT\("No deadline"\)\}/);
  assert.match(ws, /\{t\("Completed:"\)\} \{formatMeetingTime\(task\.completedAt \|\| task\.updatedAt\)\}/);
});

test("tasks without a deadline can be created and never appear on the calendar", () => {
  const ws = read("../src/components/workspace/Workspace.jsx");
  assert.match(ws, /t\("Deadline \(optional\)"\)/);
  const calendar = read("../src/components/workspace/ScheduleCalendar.jsx");
  assert.doesNotMatch(calendar, /task-nodue-/);
  // No summary bar above the calendar: adding tasks / events happens from the selected day panel.
  assert.doesNotMatch(calendar, /status-strip|TASKS ON CALENDAR/);
  assert.match(calendar, /onOpenNewTask\?\.\(selectedDateKey\)/);
  assert.match(calendar, /onOpenNewEvent\?\.\(selectedDateKey\)/);
});

test("the List / Calendar switch follows the light / dark theme", () => {
  const theme = read("../src/styles/theme.css");
  assert.match(theme, /html\[data-mia-mode="dark"\] \.task-mode-switch \{ background: #162032; border-color: #2a3954; \}/);
  // The active background is a sliding pill behind the buttons.
  assert.match(theme, /html\[data-mia-mode="dark"\] \.task-mode-switch > \.seg-pill \{ background: rgb\(var\(--mia-accent\) \/ 0\.2\)/);
});
