import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { callLayout, isPanelVisible, togglePanel } from "../src/components/meeting/layout/layoutActions.js";
import { outcomeSections, withoutDecided } from "../src/components/meeting/call/outcomeModel.mjs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

test("the call never shows a transcript panel, whatever layout was saved", () => {
  const saved = { preset: "bottom", merged: true, tab: "script", show: { llm: true, script: true }, sidePct: 30 };
  const layout = callLayout(saved);
  assert.equal(layout.preset, "side", "subtitle layout falls back to the side column");
  assert.equal(layout.merged, false);
  assert.equal(isPanelVisible(layout, "script"), false);
  assert.equal(isPanelVisible(layout, "llm"), true);
  assert.deepEqual(togglePanel(layout, "llm").patch, { show: { llm: false } });
  assert.equal(callLayout({ ...saved, preset: "focus" }).preset, "focus");
  assert.equal(saved.show.script, true, "saved preferences are not changed");
});

test("meeting outcome sections: summary, approved items and pending proposals", () => {
  assert.deepEqual(outcomeSections(null), { summary: false, items: false, pending: false });
  assert.deepEqual(outcomeSections({
    summary: { topics: [], text: "Agreed on Friday.", agendaDone: [] }, tasks: [{ id: "t" }], events: [], pending: [],
  }), { summary: true, items: true, pending: false });
  assert.deepEqual(outcomeSections({
    summary: { topics: [], text: null, agendaDone: ["Dates"] }, tasks: [], events: [], pending: [{ id: "p" }],
  }), { summary: true, items: false, pending: true });
});

test("a decided proposal leaves the waiting list; restoring keeps it", () => {
  const pending = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(withoutDecided(pending, "a", "applied"), [{ id: "b" }]);
  assert.deepEqual(withoutDecided(pending, "b", "dismissed"), [{ id: "a" }]);
  assert.equal(withoutDecided(pending, "a", "pending"), pending);
});

test("users get no transcript, recordings or ZIP in the call or after it", () => {
  const call = read("../src/components/meeting/call/MultiTrackCall.jsx");
  const hook = read("../src/components/meeting/call/useMultiTrackCall.js");
  const results = read("../src/components/meeting/call/CallResults.jsx");
  for (const source of [call, hook, results]) {
    assert.doesNotMatch(source, /\/streaming|\/transcripts|export\.zip|\/audio\//);
  }
  assert.doesNotMatch(call, /CallTranscript|onSeekSegment/);
  assert.match(results, /getMeetingOutcome/);
});

test("End releases the call and shows results in the room and in the meeting list", () => {
  const call = read("../src/components/meeting/call/MultiTrackCall.jsx");
  assert.match(call, /if \(!call\.ended \|\| !call\.joined\) return;\s*void call\.leave\(\);\s*onCallExit\?\.\(\);/);
  assert.match(call, /if \(call\.ended \|\| \(!call\.joined && pre\.status && pre\.status\.phase !== "OPEN"\)\)[\s\S]+?<CallResults meetingId=\{meetingId\}/);
  const workspace = read("../src/components/workspace/Workspace.jsx");
  // ENDED is plain accent-coloured text (no box) that follows the light / dark theme; no meeting ID on the card.
  assert.match(workspace, /meeting\.ended && <span className="meeting-ended-tag">\{t\("ENDED"\)\}<\/span>/);
  assert.match(read("../src/components/workspace/Workspace.css"), /\.meeting-ended-tag\{[^}]*color:rgb\(var\(--mia-accent-600\)\)\}/);
  assert.match(read("../src/styles/theme.css"), /html\[data-mia-mode="dark"\] \.meeting-ended-tag \{ color: rgb\(var\(--mia-accent-300\)\); \}/);
  assert.doesNotMatch(workspace, /<span className="proposal-id">\{meeting\.meetId\}<\/span>/);
  assert.match(workspace, /meeting\.ended \? t\("View results"\) : t\("Join room"\)/);
});

test("meeting cards: name as the heading, OWNER tag only for the meeting's owner", () => {
  const workspace = read("../src/components/workspace/Workspace.jsx");
  assert.match(workspace, /\{meetingDeletable && <span className="type-pill purple">\{t\("OWNER"\)\}<\/span>\}/);
  assert.match(workspace, /<h3 className="meeting-card-title">\{meeting\.name \|\| i18nT\("Meeting"\)\}<\/h3>/);
  assert.match(read("../src/components/workspace/Workspace.css"), /h3\.meeting-card-title\{[^}]*font-weight:800/);
  assert.doesNotMatch(workspace, /Owned meeting \(Host\)|Shared \/ Joined meeting/);
  // Below the name only the creation time; no room description, no "current meeting members" sidebar.
  assert.match(workspace, /<p className="meeting-card-date"><FiCalendar \/> \{formatMeetingTime\(meeting\.createdAt\)\}<\/p>/);
  assert.doesNotMatch(workspace, /WebRTC room with pre-join lobby|Current meeting members|nav-members/);
  // Sidebar: only the icon + label grow (hover / active); one highlight slides behind the active item.
  const css = read("../src/components/workspace/Workspace.css");
  assert.match(css, /\.workspace-nav button\.active \.nav-label\{transform:scale\(1\.1\)\}/);
  assert.match(css, /\.nav-indicator\{position:absolute;/);
  assert.match(workspace, /<span className="nav-indicator" aria-hidden="true" ref=\{navIndicatorRef\} \/>/);
});

test("meeting and task cards: delete button top-right like projects; project name then OWNER on the left; ENDED bottom-left", () => {
  const ws = read("../src/components/workspace/Workspace.jsx");
  // Meeting: [project name][OWNER] ... [delete]
  assert.match(ws, /<span className="meeting-project-tag"[^>]*>\{proj\.name\}<\/span>\}\s*\{meetingDeletable && <span className="type-pill purple">\{t\("OWNER"\)\}<\/span>\}\s*<\/div>\s*\{!selectingMeetings && meetingDeletable && \(\s*<button type="button" className="card-delete-button"[^>]*\s*onClick=\{\(\) => deleteMeetings\(\[meeting\.meetId\]\)\}/);
  // Task rows: delete button at the right end of the row.
  assert.match(ws, /\{!selectingTasks && canManageTask && \(\s*<button type="button" className="card-delete-button task-row-delete"[^>]*\s*onClick=\{\(\) => deleteTasks\(\[task\.id\]\)\}/);
  assert.match(ws, /const deleteSelectedMeetings = \(\) => deleteMeetings\(\[\.\.\.selectedMeetingIds\]\);/);
  assert.match(ws, /const deleteSelectedTasks = \(\) => deleteTasks\(\[\.\.\.selectedTaskIds\]\);/);
  // Same look as the project delete button.
  assert.match(read("../src/components/workspace/Workspace.css"), /\.card-delete-button\{[^}]*border:1px solid #fecdd3;[^}]*color:#e11d48/);
  // ENDED sits in the bottom action row, pushed to the left.
  assert.match(ws, /<div className="card-actions" style=\{\{ flexWrap: "wrap" \}\}>\s*\{meeting\.ended && <span className="meeting-ended-tag">/);
  assert.match(read("../src/components/workspace/Workspace.css"), /\.card-actions \.meeting-ended-tag\{margin-right:auto/);
});
