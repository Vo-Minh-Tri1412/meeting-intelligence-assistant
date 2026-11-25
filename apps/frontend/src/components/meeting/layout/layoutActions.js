// Pure helpers for the meeting-room layout (prefs.meeting.layout).
//   preset "side":   video | right column (LLM + transcript, stacked or merged into tabs)
//   preset "bottom": video | LLM column, transcript strip under both (subtitle style)
//   preset "focus":  video only; panels open as a temporary overlay drawer
// `drawer` is local UI state for the focus preset: null | "llm" | "script".

export const PANELS = ["llm", "script"];

const usesTabs = (layout) => layout.preset === "side" && layout.merged;

/** Layout patch (and next drawer) after pressing the footer button for a panel. */
export function togglePanel(layout, name, drawer = null) {
  if (layout.preset === "focus") {
    return { patch: null, drawer: drawer === name ? null : name };
  }
  if (usesTabs(layout)) {
    const open = layout.show.llm || layout.show.script;
    if (open && layout.tab === name) return { patch: { show: { llm: false, script: false } }, drawer };
    return { patch: { tab: name, show: { llm: true, script: true } }, drawer };
  }
  return { patch: { show: { [name]: !layout.show[name] } }, drawer };
}

/** Is this panel's content on screen right now? */
export function isPanelVisible(layout, name, drawer = null) {
  if (layout.preset === "focus") return drawer === name;
  if (usesTabs(layout)) return Boolean((layout.show.llm || layout.show.script) && layout.tab === name);
  return Boolean(layout.show[name]);
}

/** Patch + drawer that make a panel visible (e.g. jumping to a transcript line). */
export function revealPanel(layout, name, drawer = null) {
  if (isPanelVisible(layout, name, drawer)) return { patch: null, drawer };
  if (layout.preset === "focus") return { patch: null, drawer: name };
  if (usesTabs(layout)) return { patch: { tab: name, show: { llm: true, script: true } }, drawer };
  return { patch: { show: { [name]: true } }, drawer };
}

export function clampPct(value, min, max) {
  return Math.min(max, Math.max(min, Math.round(value * 10) / 10));
}

/**
 * The multi-track call shows no transcript (it only feeds the LLM): the subtitle layout falls back
 * to "side" and the right column holds just the LLM panel.
 */
export function callLayout(layout) {
  return {
    ...layout,
    preset: layout.preset === "bottom" ? "side" : layout.preset,
    merged: false,
    tab: "llm",
    show: { ...layout.show, script: false },
  };
}
