import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression: with OS animations on, the GSAP intro left an inline transform on .header-actions,
// trapping the avatar menu under .workspace-view-content (visible but not clickable).
const css = readFileSync(new URL("../src/components/workspace/Workspace.css", import.meta.url), "utf8");
const jsx = readFileSync(new URL("../src/components/workspace/Workspace.jsx", import.meta.url), "utf8");

test("workspace header is positioned above the content stacking context", () => {
  const rule = css.match(/\.workspace-header\{position:relative;z-index:(\d+)\}/);
  assert.ok(rule, "expected .workspace-header{position:relative;z-index:N}");
  const backdrop = Number(css.match(/\.workspace-modal-backdrop\{[^}]*z-index:(\d+)/)[1]);
  assert.ok(Number(rule[1]) >= 1 && Number(rule[1]) < backdrop, "header must stay below modal backdrops");
});

test("GSAP intro tweens on header and sidebar clear their inline transform", () => {
  for (const selector of [".workspace-header > *", ".workspace-sidebar"]) {
    const at = jsx.indexOf(`.from("${selector}", {`);
    const call = at >= 0 ? [jsx.slice(at, jsx.indexOf("}", at) + 1)] : null;
    assert.ok(call, `missing intro tween for ${selector}`);
    assert.match(call[0], /clearProps:\s*"transform,opacity"/, `${selector} must clearProps`);
  }
});
