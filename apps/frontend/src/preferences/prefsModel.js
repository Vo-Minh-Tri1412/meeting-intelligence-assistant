// UI preferences model (pure, unit-testable). Mirrors apps/backend/data/preferences.js.

// Labels are English source strings; components translate them with t() (src/i18n).
export const ACCENTS = {
  navy: { label: "Navy", hex: "#2F3C7E" },
  indigo: { label: "Indigo", hex: "#6366F1" },
  blue: { label: "Blue", hex: "#3B82F6" },
  teal: { label: "Teal", hex: "#14B8A6" },
  green: { label: "Green", hex: "#22C55E" },
  amber: { label: "Amber", hex: "#F59E0B" },
  rose: { label: "Rose", hex: "#F43F5E" },
  violet: { label: "Violet", hex: "#8B5CF6" },
};

export const MODES = { light: "Light", dark: "Dark", system: "System" };
// Language names are shown in their own language (never translated).
export const LANGUAGES = { en: "English", vi: "Tiếng Việt" };
export const TRANSCRIPT_SIZES = { sm: "Small", md: "Medium", lg: "Large", xl: "Extra large" };
export const TRANSCRIPT_PX = { sm: 12, md: 14, lg: 17, xl: 20 };
export const LAYOUT_PRESETS = {
  side: { label: "Video left, panel right" },
  focus: { label: "Video focus" },
};
// Motion is no longer a setting: the app always runs full animations.
export const MOTION = { full: "Full" };

export const DEFAULT_PREFS = Object.freeze({
  web: { mode: "light", accent: "navy" },
  meeting: {
    mode: "dark",
    accent: "indigo",
    transcriptSize: "md",
    layout: {
      preset: "side",
      merged: true,
      tab: "llm",
      show: { llm: true, script: true },
      sidePct: 30,
      bottomPct: 26,
      splitPct: 55,
    },
  },
  notifications: { sound: true, toasts: true, assistantReactions: true },
  motion: "full",
  language: "en",
});

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const oneOf = (value, allowed, fallback) => (Object.hasOwn(allowed, value) ? value : fallback);
const flag = (value, fallback) => (typeof value === "boolean" ? value : fallback);
const clamp = (value, min, max, fallback) =>
  (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback);
const BOOL_KEYS = { llm: 1, script: 1 };

/** Fill defaults and drop anything invalid. Always returns a complete object. */
export function normalizePrefs(raw) {
  const p = isObj(raw) ? raw : {};
  const d = DEFAULT_PREFS;
  const web = isObj(p.web) ? p.web : {};
  const meeting = isObj(p.meeting) ? p.meeting : {};
  const layout = isObj(meeting.layout) ? meeting.layout : {};
  const show = isObj(layout.show) ? layout.show : {};
  const notifications = isObj(p.notifications) ? p.notifications : {};
  const dl = d.meeting.layout;
  return {
    web: { mode: oneOf(web.mode, MODES, d.web.mode), accent: oneOf(web.accent, ACCENTS, d.web.accent) },
    meeting: {
      mode: oneOf(meeting.mode, MODES, d.meeting.mode),
      accent: oneOf(meeting.accent, ACCENTS, d.meeting.accent),
      transcriptSize: oneOf(meeting.transcriptSize, TRANSCRIPT_SIZES, d.meeting.transcriptSize),
      layout: {
        preset: oneOf(layout.preset, LAYOUT_PRESETS, dl.preset),
        merged: flag(layout.merged, dl.merged),
        tab: oneOf(layout.tab, BOOL_KEYS, dl.tab),
        show: { llm: flag(show.llm, dl.show.llm), script: flag(show.script, dl.show.script) },
        sidePct: clamp(layout.sidePct, 18, 50, dl.sidePct),
        bottomPct: clamp(layout.bottomPct, 15, 50, dl.bottomPct),
        splitPct: clamp(layout.splitPct, 20, 80, dl.splitPct),
      },
    },
    notifications: {
      sound: flag(notifications.sound, d.notifications.sound),
      toasts: flag(notifications.toasts, d.notifications.toasts),
      assistantReactions: flag(notifications.assistantReactions, d.notifications.assistantReactions),
    },
    motion: oneOf(p.motion, MOTION, d.motion),
    language: oneOf(p.language, LANGUAGES, d.language),
  };
}

/**
 * Preferences for an account that has none saved yet: keep this browser's look (theme, accent,
 * layout) but always start in the default language (English).
 */
export function prefsForNewAccount(browserPrefs) {
  return mergePrefs(browserPrefs, { language: DEFAULT_PREFS.language });
}

/** Deep merge a partial patch into prefs, then normalize. */
export function mergePrefs(base, patch) {
  const merge = (a, b) => {
    if (!isObj(b)) return b === undefined ? a : b;
    const out = { ...(isObj(a) ? a : {}) };
    for (const [k, v] of Object.entries(b)) out[k] = merge(out[k], v);
    return out;
  };
  return normalizePrefs(merge(base, patch));
}

export const resolveMode = (mode, systemDark) => (mode === "system" ? (systemDark ? "dark" : "light") : mode);
export const resolveReducedMotion = (motion, systemReduce) =>
  motion === "reduce" || (motion === "system" && Boolean(systemReduce));

// ---- colors -------------------------------------------------------------

export function hexToRgb(hex) {
  const n = parseInt(String(hex).replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const mix = (rgb, target, amount) => rgb.map((c, i) => Math.round(c + (target[i] - c) * amount));
const triple = (rgb) => rgb.join(" ");

function relativeLuminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** sRGB hex → "L% C H" as used by daisyUI v4 color variables. */
export function hexToOklch(hex) {
  const lin = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = lin;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.sqrt(A * A + B * B);
  const H = (Math.atan2(B, A) * 180) / Math.PI;
  return `${(L * 100).toFixed(2)}% ${C.toFixed(4)} ${((H + 360) % 360).toFixed(2)}`;
}

/** CSS custom properties for one accent: rgb triples for Tailwind + oklch for daisyUI. */
export function accentVars(key, prefix = "--mia-accent") {
  const hex = (ACCENTS[key] || ACCENTS.navy).hex;
  const rgb = hexToRgb(hex);
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  const darkText = relativeLuminance(rgb) > 0.3; // amber, green, teal get dark text
  return {
    [prefix]: triple(rgb),
    [`${prefix}-50`]: triple(mix(rgb, white, 0.92)),
    [`${prefix}-100`]: triple(mix(rgb, white, 0.84)),
    [`${prefix}-300`]: triple(mix(rgb, white, 0.45)),
    [`${prefix}-400`]: triple(mix(rgb, white, 0.22)),
    [`${prefix}-600`]: triple(mix(rgb, black, 0.12)),
    [`${prefix}-700`]: triple(mix(rgb, black, 0.25)),
    [`${prefix}-content`]: darkText ? "17 24 39" : "255 255 255",
    [`${prefix}-oklch`]: hexToOklch(hex),
    [`${prefix}-content-oklch`]: darkText ? "21% 0.034 264.67" : "100% 0 0",
  };
}
