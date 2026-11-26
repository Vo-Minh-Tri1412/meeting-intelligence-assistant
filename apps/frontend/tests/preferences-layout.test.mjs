import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PREFS, accentVars, hexToOklch, mergePrefs, normalizePrefs, resolveMode, resolveReducedMotion,
} from "../src/preferences/prefsModel.js";
import { isPanelVisible, revealPanel, togglePanel } from "../src/components/meeting/layout/layoutActions.js";

test("normalizePrefs fills defaults and drops invalid values", () => {
  const p = normalizePrefs({ web: { mode: "neon", accent: "teal" }, meeting: { layout: { sidePct: 99, show: { llm: "no" } } }, motion: "reduce" });
  assert.equal(p.web.mode, "light");
  assert.equal(p.web.accent, "teal");
  assert.equal(p.meeting.layout.sidePct, 50);
  assert.equal(p.meeting.layout.show.llm, true);
  // Motion is no longer a setting: saved "reduce" falls back to full animations.
  assert.equal(p.motion, "full");
  assert.equal(normalizePrefs({ meeting: { layout: { preset: "bottom" } } }).meeting.layout.preset, "side");
  assert.deepEqual(normalizePrefs(undefined), normalizePrefs(DEFAULT_PREFS));
});

test("mergePrefs deep-merges partial patches", () => {
  const p = mergePrefs(DEFAULT_PREFS, { meeting: { layout: { show: { script: false } } } });
  assert.equal(p.meeting.layout.show.script, false);
  assert.equal(p.meeting.layout.show.llm, true);
  assert.equal(p.meeting.layout.preset, "side");
});

test("mode and motion resolution follow the system when asked", () => {
  assert.equal(resolveMode("system", true), "dark");
  assert.equal(resolveMode("light", true), "light");
  assert.equal(resolveReducedMotion("system", true), true);
  assert.equal(resolveReducedMotion("full", true), false);
});

test("accent colors produce rgb triples, readable text and daisyUI oklch", () => {
  const navy = accentVars("navy");
  assert.equal(navy["--mia-accent"], "47 60 126");
  assert.equal(navy["--mia-accent-content"], "255 255 255");
  assert.equal(accentVars("amber")["--mia-accent-content"], "17 24 39");
  assert.match(hexToOklch("#ffffff"), /^100\.00% 0\.0000/);
  assert.match(hexToOklch("#2F3C7E"), /^3\d\.\d\d% 0\.1\d+ 2\d\d\.\d\d$/);
});

const layout = (over = {}) => ({ ...DEFAULT_PREFS.meeting.layout, ...over });

test("merged side layout: footer buttons switch tabs, second press hides the column", () => {
  const l = layout({ merged: true, tab: "llm", show: { llm: true, script: true } });
  assert.equal(isPanelVisible(l, "llm"), true);
  assert.equal(isPanelVisible(l, "script"), false);
  assert.deepEqual(togglePanel(l, "script").patch, { tab: "script", show: { llm: true, script: true } });
  assert.deepEqual(togglePanel(l, "llm").patch, { show: { llm: false, script: false } });
});

test("stacked and bottom layouts toggle each panel independently", () => {
  for (const preset of ["side", "bottom"]) {
    const l = layout({ preset, merged: false, show: { llm: true, script: true } });
    assert.deepEqual(togglePanel(l, "script").patch, { show: { script: false } });
    assert.equal(isPanelVisible(l, "script"), true);
  }
});

test("focus layout uses a temporary drawer and reveal opens it", () => {
  const l = layout({ preset: "focus" });
  assert.deepEqual(togglePanel(l, "llm", null), { patch: null, drawer: "llm" });
  assert.deepEqual(togglePanel(l, "llm", "llm"), { patch: null, drawer: null });
  assert.equal(isPanelVisible(l, "script", "llm"), false);
  assert.deepEqual(revealPanel(l, "script", "llm"), { patch: null, drawer: "script" });
  const hidden = layout({ preset: "side", merged: false, show: { llm: true, script: false } });
  assert.deepEqual(revealPanel(hidden, "script").patch, { show: { script: true } });
});
